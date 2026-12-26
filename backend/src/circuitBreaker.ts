/**
 * Lightweight dependency Circuit Breaker & Timeout guard so a degraded downstream
 * dependency (Redis, S3, Auth gateway, external exporter) fails fast without cascading hangs.
 */

import { logWarn } from "./logger.js";

export type CircuitState = "closed" | "open" | "half_open";

export class CircuitBreakerOpenError extends Error {
  readonly statusCode = 503;
  readonly code = "SERVICE_DEGRADED";
  readonly title = "Downstream dependency temporarily unavailable";

  constructor(readonly breakerName: string) {
    super(`Circuit breaker '${breakerName}' is OPEN; failing fast.`);
    this.name = "CircuitBreakerOpenError";
  }
}

export interface CircuitBreakerSnapshot {
  readonly name: string;
  readonly state: CircuitState;
  readonly consecutive_failures: number;
  readonly total_failures: number;
  readonly total_short_circuits: number;
  readonly opened_at: string | null;
}

export class CircuitBreaker {
  readonly name: string;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly timeoutMs: number;
  private readonly nowMs: () => number;

  private state: CircuitState = "closed";
  private consecutiveFailures = 0;
  private totalFailures = 0;
  private totalShortCircuits = 0;
  private openedAtMs: number | null = null;

  constructor(options: {
    name: string;
    failureThreshold?: number;
    cooldownMs?: number;
    timeoutMs?: number;
    nowMs?: () => number;
  }) {
    this.name = options.name;
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 5);
    this.cooldownMs = Math.max(100, options.cooldownMs ?? 30_000);
    this.timeoutMs = Math.max(50, options.timeoutMs ?? 8_000);
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  getState(): CircuitState {
    if (
      this.state === "open" &&
      this.openedAtMs !== null &&
      this.nowMs() - this.openedAtMs >= this.cooldownMs
    ) {
      return "half_open";
    }
    return this.state;
  }

  private transitionTo(next: CircuitState, reason: string): void {
    if (this.state === next) return;
    const prev = this.state;
    this.state = next;
    if (next === "open") {
      this.openedAtMs = this.nowMs();
    } else if (next === "closed") {
      this.openedAtMs = null;
      this.consecutiveFailures = 0;
    }
    logWarn("circuit_breaker_transition", {
      breaker: this.name,
      from: prev,
      to: next,
      reason,
      consecutive_failures: this.consecutiveFailures,
    });
  }

  async execute<T>(fn: () => Promise<T>, overrideTimeoutMs?: number): Promise<T> {
    const current = this.getState();
    if (current === "open") {
      this.totalShortCircuits += 1;
      throw new CircuitBreakerOpenError(this.name);
    }
    if (current === "half_open" && this.state === "open") {
      this.transitionTo("half_open", "cooldown_elapsed");
    }

    const effectiveTimeout = overrideTimeoutMs ?? this.timeoutMs;
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        fn(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`CircuitBreaker(${this.name}) operation timed out after ${effectiveTimeout}ms`));
          }, effectiveTimeout);
        }),
      ]);
      this.consecutiveFailures = 0;
      if (this.state !== "closed") {
        this.transitionTo("closed", "probe_succeeded");
      }
      return result;
    } catch (err) {
      this.consecutiveFailures += 1;
      this.totalFailures += 1;
      if (this.state === "half_open" || this.consecutiveFailures >= this.failureThreshold) {
        this.transitionTo("open", err instanceof Error ? err.message : "execution_failed");
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  getSnapshot(): CircuitBreakerSnapshot {
    return {
      name: this.name,
      state: this.getState(),
      consecutive_failures: this.consecutiveFailures,
      total_failures: this.totalFailures,
      total_short_circuits: this.totalShortCircuits,
      opened_at: this.openedAtMs !== null ? new Date(this.openedAtMs).toISOString() : null,
    };
  }

  reset(): void {
    this.state = "closed";
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
  }
}

export class CircuitBreakerRegistry {
  private readonly breakers = new Map<string, CircuitBreaker>();

  register(breaker: CircuitBreaker): CircuitBreaker {
    this.breakers.set(breaker.name, breaker);
    return breaker;
  }

  getOrCreate(options: {
    name: string;
    failureThreshold?: number;
    cooldownMs?: number;
    timeoutMs?: number;
  }): CircuitBreaker {
    const existing = this.breakers.get(options.name);
    if (existing) return existing;
    const created = new CircuitBreaker(options);
    this.breakers.set(options.name, created);
    return created;
  }

  getSnapshot(): CircuitBreakerSnapshot[] {
    return [...this.breakers.values()].map((b) => b.getSnapshot());
  }
}
