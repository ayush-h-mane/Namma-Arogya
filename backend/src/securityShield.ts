/**
 * Namma Arogya — Application WAF + Behavioral IDS + Active IPS Quarantine Engine.
 *
 * Complements AWS WAF (Edge/CloudFront) with deep request/payload inspection, behavioral brute-force
 * and role-enumeration detection, zero-PHI structured SIEM logging, and automated temporary IP quarantine.
 */

export type ThreatSeverity = "low" | "medium" | "high" | "critical";
export type SecurityEngineType = "waf" | "ids" | "ips";

export interface SecuritySignatureMatch {
  readonly engine: SecurityEngineType;
  readonly category: string;
  readonly severity: ThreatSeverity;
  readonly weight: number;
  readonly blockImmediately: boolean;
  readonly reason: string;
}

export interface ActiveIpsBlock {
  readonly ip_address: string;
  readonly reason: string;
  readonly blocked_at: string;
  readonly blocked_until: string;
  readonly offense_count: number;
}

export interface SiemAlertEventInput {
  readonly eventType: string;
  readonly severity: ThreatSeverity;
  readonly actorUserId?: string | null;
  readonly clinicId?: string | null;
  readonly clientIp: string;
  readonly requestId: string;
  readonly details: Record<string, unknown>;
}

export interface SecurityShieldSnapshot {
  readonly total_inspected: number;
  readonly waf_blocked_count: number;
  readonly ids_alerts_count: number;
  readonly ips_quarantined_blocks_count: number;
  readonly active_quarantined_ips: ActiveIpsBlock[];
}

interface IpThreatRecord {
  score: number;
  windowStartMs: number;
  offenseCount: number;
  blockedAtMs: number | null;
  blockedUntilMs: number | null;
  blockReason: string | null;
}

const DISALLOWED_METHODS = new Set(["TRACE", "TRACK", "PROPFIND", "CONNECT"]);

const MAX_API_JSON_BYTES = 262_144; // 256 KB
const THREAT_WINDOW_MS = 15 * 60_000;
const QUARANTINE_THRESHOLD = 100;
const BASE_QUARANTINE_MS = 15 * 60_000;
const REPEAT_QUARANTINE_MS = 60 * 60_000;
const MAX_TRACKED_IPS = 10_000;

interface SignatureRule {
  readonly category: string;
  readonly severity: ThreatSeverity;
  readonly weight: number;
  readonly blockImmediately: boolean;
  readonly pattern: RegExp;
  readonly reason: string;
}

// Tuned to detect unambiguous exploit syntax without false-positiving on clinical text.
const URI_AND_QUERY_SIGNATURES: readonly SignatureRule[] = [
  {
    category: "path_traversal_probe",
    severity: "critical",
    weight: 100,
    blockImmediately: true,
    pattern: /(?:^|\/)(?:\.\.[/\\]|%2e%2e|%252e%252e|etc\/passwd|\.env\b|\.git\b|\.aws\/credentials|web-inf)/i,
    reason: "Path traversal or secret file probe detected.",
  },
  {
    category: "ssrf_probe",
    severity: "critical",
    weight: 100,
    blockImmediately: true,
    pattern: /(?:169\.254\.169\.254|169\.254\.170\.2|metadata\.google\.internal)/i,
    reason: "Cloud instance metadata SSRF probe detected.",
  },
  {
    category: "sqli_probe",
    severity: "high",
    weight: 60,
    blockImmediately: true,
    pattern: /(?:\bUNION\s+(?:ALL\s+)?SELECT\b|;\s*DROP\s+TABLE\b|\bpg_sleep\s*\(|'\s*(?:OR|AND)\s*'?\d+'?\s*=\s*'?\d+|\binformation_schema\.tables\b)/i,
    reason: "SQL injection signature detected in URL/query.",
  },
  {
    category: "xss_probe",
    severity: "high",
    weight: 50,
    blockImmediately: true,
    pattern: /(?:<\s*script\b|javascript:|<\s*iframe\b|\bonerror\s*=|\bonload\s*=)/i,
    reason: "XSS payload signature detected in URL/query.",
  },
  {
    category: "jndi_exploit_probe",
    severity: "critical",
    weight: 100,
    blockImmediately: true,
    pattern: /\$\{\s*jndi:/i,
    reason: "JNDI remote code execution probe detected.",
  },
];

const BODY_SIGNATURES: readonly SignatureRule[] = [
  {
    category: "sqli_probe",
    severity: "high",
    weight: 60,
    blockImmediately: true,
    pattern: /(?:\bUNION\s+(?:ALL\s+)?SELECT\b|;\s*DROP\s+TABLE\b|\bpg_sleep\s*\(|'\s*(?:OR|AND)\s*'?\d+'?\s*=\s*'?\d+|\binformation_schema\.tables\b)/i,
    reason: "SQL injection signature detected in request payload.",
  },
  {
    category: "xss_probe",
    severity: "high",
    weight: 50,
    blockImmediately: true,
    pattern: /(?:<\s*script\b|javascript:|<\s*iframe\b|\bonerror\s*=|\bonload\s*=)/i,
    reason: "Script injection / XSS signature detected in request payload.",
  },
  {
    category: "ssrf_probe",
    severity: "critical",
    weight: 100,
    blockImmediately: true,
    pattern: /(?:169\.254\.169\.254|169\.254\.170\.2|metadata\.google\.internal)/i,
    reason: "Cloud instance metadata SSRF probe detected in request payload.",
  },
  {
    category: "jndi_exploit_probe",
    severity: "critical",
    weight: 100,
    blockImmediately: true,
    pattern: /\$\{\s*jndi:/i,
    reason: "JNDI remote code execution probe detected in request payload.",
  },
  {
    category: "cmd_injection_probe",
    severity: "high",
    weight: 60,
    blockImmediately: true,
    pattern: /(?:;\s*(?:cat|rm|wget|curl|nc|bash|sh)\s+\/|\$\(\s*(?:whoami|id|uname|cat)\s*\))/i,
    reason: "Shell command injection pattern detected in request payload.",
  },
];

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export class SecurityShield {
  private readonly ipTracker = new Map<string, IpThreatRecord>();
  private totalInspected = 0;
  private wafBlockedCount = 0;
  private idsAlertsCount = 0;
  private ipsQuarantinedBlocksCount = 0;
  private readonly onPersistEvent?: (ev: SiemAlertEventInput) => Promise<void>;

  constructor(options?: { onPersistEvent?: (ev: SiemAlertEventInput) => Promise<void> }) {
    this.onPersistEvent = options?.onPersistEvent;
  }

  private getOrCreateRecord(ip: string, nowMs: number): IpThreatRecord {
    const existing = this.ipTracker.get(ip);
    if (existing) {
      if (nowMs - existing.windowStartMs > THREAT_WINDOW_MS) {
        existing.score = 0;
        existing.windowStartMs = nowMs;
      }
      if (existing.blockedUntilMs !== null && nowMs >= existing.blockedUntilMs) {
        existing.blockedUntilMs = null;
        existing.blockedAtMs = null;
        existing.blockReason = null;
      }
      return existing;
    }

    if (this.ipTracker.size >= MAX_TRACKED_IPS) {
      const oldestKey = this.ipTracker.keys().next().value;
      if (oldestKey) this.ipTracker.delete(oldestKey);
    }

    const created: IpThreatRecord = {
      score: 0,
      windowStartMs: nowMs,
      offenseCount: 0,
      blockedAtMs: null,
      blockedUntilMs: null,
      blockReason: null,
    };
    this.ipTracker.set(ip, created);
    return created;
  }

  private emitSiemAlert(input: SiemAlertEventInput, engine: SecurityEngineType): void {
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "siem_security_alert",
        engine,
        event_type: input.eventType,
        severity: input.severity,
        client_ip: input.clientIp,
        request_id: input.requestId,
        details: input.details,
      }),
    );

    if (this.onPersistEvent) {
      void this.onPersistEvent(input).catch(() => undefined);
    }
  }

  private recordDetection(params: {
    clientIp: string;
    requestId: string;
    path: string;
    actorUserId?: string | null;
    match: SecuritySignatureMatch;
    nowMs?: number;
  }): { quarantined: boolean; retryAfterSeconds: number } {
    const nowMs = params.nowMs ?? Date.now();
    const rec = this.getOrCreateRecord(params.clientIp, nowMs);
    rec.score += params.match.weight;
    this.idsAlertsCount += 1;

    let quarantined = false;
    let retryAfterSeconds = 0;

    if (rec.score >= QUARANTINE_THRESHOLD || params.match.blockImmediately) {
      rec.offenseCount += 1;
      const durationMs = rec.offenseCount > 1 ? REPEAT_QUARANTINE_MS : BASE_QUARANTINE_MS;
      rec.blockedAtMs = nowMs;
      rec.blockedUntilMs = nowMs + durationMs;
      rec.blockReason = `${params.match.category}: ${params.match.reason}`;
      quarantined = true;
      retryAfterSeconds = Math.max(1, Math.ceil(durationMs / 1000));
    }

    this.emitSiemAlert(
      {
        eventType: quarantined ? `ips_${params.match.category}` : `ids_${params.match.category}`,
        severity: params.match.severity,
        actorUserId: params.actorUserId ?? null,
        clientIp: params.clientIp,
        requestId: params.requestId,
        details: {
          path: params.path,
          category: params.match.category,
          threat_score: rec.score,
          quarantined,
        },
      },
      quarantined ? "ips" : params.match.engine,
    );

    return { quarantined, retryAfterSeconds };
  }

  inspectRequestHead(params: {
    method: string;
    rawUrl: string;
    pathname: string;
    contentLengthHeader?: string;
    clientIp: string;
    requestId: string;
    nowMs?: number;
  }):
    | { allowed: true }
    | {
        allowed: false;
        status: 400 | 403 | 405 | 413;
        code: string;
        title: string;
        detail: string;
        retryAfterSeconds?: number;
      } {
    if (params.pathname === "/api/v1/health/live" || params.pathname === "/health/live" ||
        params.pathname === "/api/v1/health/ready" || params.pathname === "/health/ready") {
      return { allowed: true };
    }

    const nowMs = params.nowMs ?? Date.now();
    this.totalInspected += 1;
    const rec = this.getOrCreateRecord(params.clientIp, nowMs);

    if (rec.blockedUntilMs !== null && nowMs < rec.blockedUntilMs) {
      this.ipsQuarantinedBlocksCount += 1;
      const retryAfterSeconds = Math.max(1, Math.ceil((rec.blockedUntilMs - nowMs) / 1000));
      return {
        allowed: false,
        status: 403,
        code: "IPS_INTRUSION_BLOCKED",
        title: "IP temporarily quarantined by IPS",
        detail: "Suspicious activity triggered temporary intrusion prevention quarantine.",
        retryAfterSeconds,
      };
    }

    if (DISALLOWED_METHODS.has(params.method.toUpperCase())) {
      this.wafBlockedCount += 1;
      this.recordDetection({
        clientIp: params.clientIp,
        requestId: params.requestId,
        path: params.pathname,
        nowMs,
        match: {
          engine: "waf",
          category: "disallowed_http_method",
          severity: "medium",
          weight: 50,
          blockImmediately: false,
          reason: `Disallowed HTTP method ${params.method}.`,
        },
      });
      return {
        allowed: false,
        status: 405,
        code: "WAF_METHOD_BLOCKED",
        title: "Method blocked by application firewall",
        detail: "HTTP method is not permitted.",
      };
    }

    if (params.contentLengthHeader) {
      const len = Number(params.contentLengthHeader);
      if (Number.isFinite(len) && len > MAX_API_JSON_BYTES) {
        this.wafBlockedCount += 1;
        return {
          allowed: false,
          status: 413,
          code: "WAF_PAYLOAD_TOO_LARGE",
          title: "Payload exceeds firewall limit",
          detail: "API request payload exceeds 256 KB protection threshold.",
        };
      }
    }

    const decoded = safeDecode(params.rawUrl);
    for (const rule of URI_AND_QUERY_SIGNATURES) {
      if (rule.pattern.test(params.rawUrl) || rule.pattern.test(decoded)) {
        this.wafBlockedCount += 1;
        const outcome = this.recordDetection({
          clientIp: params.clientIp,
          requestId: params.requestId,
          path: params.pathname,
          nowMs,
          match: {
            engine: "waf",
            category: rule.category,
            severity: rule.severity,
            weight: rule.weight,
            blockImmediately: rule.blockImmediately,
            reason: rule.reason,
          },
        });
        return {
          allowed: false,
          status: 403,
          code: outcome.quarantined ? "IPS_INTRUSION_BLOCKED" : "WAF_SIGNATURE_BLOCKED",
          title: "Request blocked by Namma Arogya Firewall / IPS",
          detail: rule.reason,
          retryAfterSeconds: outcome.retryAfterSeconds || undefined,
        };
      }
    }

    return { allowed: true };
  }

  inspectJsonBodyText(params: {
    bodyText: string;
    pathname: string;
    clientIp: string;
    requestId: string;
    nowMs?: number;
  }):
    | { allowed: true }
    | {
        allowed: false;
        status: 403;
        code: string;
        title: string;
        detail: string;
        retryAfterSeconds?: number;
      } {
    if (!params.bodyText) return { allowed: true };
    const nowMs = params.nowMs ?? Date.now();

    for (const rule of BODY_SIGNATURES) {
      if (rule.pattern.test(params.bodyText)) {
        this.wafBlockedCount += 1;
        const outcome = this.recordDetection({
          clientIp: params.clientIp,
          requestId: params.requestId,
          path: params.pathname,
          nowMs,
          match: {
            engine: "ips",
            category: rule.category,
            severity: rule.severity,
            weight: rule.weight,
            blockImmediately: rule.blockImmediately,
            reason: rule.reason,
          },
        });
        return {
          allowed: false,
          status: 403,
          code: "IPS_INTRUSION_BLOCKED",
          title: "Malicious payload blocked by IPS",
          detail: rule.reason,
          retryAfterSeconds: outcome.retryAfterSeconds || undefined,
        };
      }
    }

    return { allowed: true };
  }

  recordBehavioralSignal(params: {
    clientIp: string;
    eventType: string;
    severity: ThreatSeverity;
    weight?: number;
    path: string;
    requestId: string;
    actorUserId?: string | null;
    nowMs?: number;
  }): { quarantined: boolean; retryAfterSeconds: number } {
    const defaultWeight =
      params.severity === "critical"
        ? 60
        : params.severity === "high"
          ? 40
          : params.severity === "medium"
            ? 25
            : 10;
    return this.recordDetection({
      clientIp: params.clientIp,
      requestId: params.requestId,
      path: params.path,
      actorUserId: params.actorUserId ?? null,
      nowMs: params.nowMs,
      match: {
        engine: "ids",
        category: params.eventType,
        severity: params.severity,
        weight: params.weight ?? defaultWeight,
        blockImmediately: false,
        reason: `Behavioral anomaly threshold activity (${params.eventType}).`,
      },
    });
  }

  listActiveBlocks(nowMs = Date.now()): ActiveIpsBlock[] {
    const blocks: ActiveIpsBlock[] = [];
    for (const [ip, rec] of this.ipTracker.entries()) {
      if (rec.blockedUntilMs !== null && nowMs < rec.blockedUntilMs && rec.blockedAtMs !== null) {
        blocks.push({
          ip_address: ip,
          reason: rec.blockReason ?? "Intrusion prevention threshold exceeded",
          blocked_at: new Date(rec.blockedAtMs).toISOString(),
          blocked_until: new Date(rec.blockedUntilMs).toISOString(),
          offense_count: rec.offenseCount,
        });
      }
    }
    return blocks;
  }

  unblockIp(ipAddress: string): boolean {
    const rec = this.ipTracker.get(ipAddress);
    if (!rec) return false;
    const hadBlock = rec.blockedUntilMs !== null;
    rec.score = 0;
    rec.blockedAtMs = null;
    rec.blockedUntilMs = null;
    rec.blockReason = null;
    return hadBlock;
  }

  getMetricsSnapshot(nowMs = Date.now()): SecurityShieldSnapshot {
    return {
      total_inspected: this.totalInspected,
      waf_blocked_count: this.wafBlockedCount,
      ids_alerts_count: this.idsAlertsCount,
      ips_quarantined_blocks_count: this.ipsQuarantinedBlocksCount,
      active_quarantined_ips: this.listActiveBlocks(nowMs),
    };
  }
}
