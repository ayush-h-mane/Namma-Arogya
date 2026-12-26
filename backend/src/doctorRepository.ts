/**
 * Slice 2 PostgreSQL 17 Doctor Provisioning & Doctor-Only Single-Active-Clinic Session Repository.
 *
 * Enforces `DOC-01`:
 * - A verified doctor affiliated with multiple clinics can hold AT MOST ONE active clinic session
 *   at a time.
 * - Attempting to start a session in Clinic B while a non-expired session in Clinic A is active
 *   is atomically DENIED (`409 ACTIVE_CLINIC_SESSION_EXISTS`) using a PostgreSQL per-doctor
 *   advisory transaction lock + `SELECT ... FOR UPDATE`, and writes immutable `audit_logs` and
 *   `security_events` records.
 * - Patients and future non-doctor staff NEVER interact with `doctor_active_clinic_sessions`.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import { sanitizeAuditMetadata } from "./schemas.js";

export const DOCTOR_SESSION_LEASE_MINUTES = 30;

export interface DoctorProfileDTO {
  readonly user_id: string;
  readonly full_name: string;
  readonly registration_number: string;
  readonly discipline: "medical" | "dental";
  readonly specialty: string;
  readonly verification_status: "pending" | "verified" | "suspended";
}

export interface DoctorClinicMembershipDTO {
  readonly membership_id: string;
  readonly clinic_id: string;
  readonly clinic_slug: string;
  readonly clinic_code: string;
  readonly clinic_name: string;
  readonly city: string;
  readonly state: string;
  readonly clinic_status: string;
  readonly membership_status: string;
  readonly role_code: string;
}

export interface DoctorActiveClinicSessionDTO {
  readonly clinic_id: string;
  readonly clinic_slug: string;
  readonly clinic_code: string;
  readonly clinic_name: string;
  readonly city: string;
  readonly state: string;
  readonly session_version: number;
  readonly acquired_at: string;
  readonly last_seen_at: string;
  readonly expires_at: string;
}

export interface DoctorAccountContext {
  readonly profile: DoctorProfileDTO | null;
  readonly memberships: DoctorClinicMembershipDTO[];
  readonly activeSession: DoctorActiveClinicSessionDTO | null;
}

export class DoctorSessionConflictError extends Error {
  constructor(
    readonly activeClinicId: string,
    readonly activeClinicSlug: string,
    readonly activeClinicName: string,
    readonly expiresAt: string,
  ) {
    super(
      `You already have an active clinic session at ${activeClinicName}. End that clinic session before signing into another clinic.`,
    );
    this.name = "DoctorSessionConflictError";
  }
}

export class DoctorAccessError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "DoctorAccessError";
  }
}

export interface DoctorRepository {
  getDoctorContext(userId: string): Promise<DoctorAccountContext>;
  startClinicSession(params: {
    userId: string;
    targetClinicId?: string;
    targetClinicSlug?: string;
    sessionTokenHash: string;
    requestId: string;
    clientIp: string | null;
    leaseMinutes?: number;
  }): Promise<DoctorActiveClinicSessionDTO>;
  endClinicSession(params: {
    userId: string;
    onlyIfTokenHash?: string;
    requestId: string;
    clientIp: string | null;
    reason: string;
  }): Promise<{ released: boolean; clinic_id: string | null }>;
  requireActiveClinicWorkspace(params: {
    userId: string;
    clinicIdOrSlug: string;
    requestId: string;
    clientIp: string | null;
    leaseMinutes?: number;
  }): Promise<{
    doctor: DoctorProfileDTO;
    activeSession: DoctorActiveClinicSessionDTO;
  }>;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PostgresDoctorRepository implements DoctorRepository {
  private poolPromise: Promise<pg.Pool> | null = null;

  private getPool(): Promise<pg.Pool> {
    if (!this.poolPromise) {
      this.poolPromise = (async () => {
        const connector = createDatabaseConnector();
        const cfg = await connector.pgConfig();
        return new pg.Pool(cfg);
      })().catch((err) => {
        this.poolPromise = null;
        throw err;
      });
    }
    return this.poolPromise;
  }

  private async insertAudit(
    client: pg.PoolClient,
    params: {
      actorUserId: string;
      clinicId: string | null;
      action: string;
      outcome: "success" | "denied" | "failure";
      requestId: string;
      clientIp: string | null;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    const clean = sanitizeAuditMetadata(params.metadata);
    await client.query(
      `
      INSERT INTO public.audit_logs (
        request_contour, actor_user_id, clinic_id, action,
        resource_type, resource_id, outcome, request_id, client_ip, metadata_json
      ) VALUES ('tenant_staff', $1, $2, $3, 'doctor_clinic_session', $2, $4, $5, $6, $7::jsonb)
      `,
      [
        params.actorUserId,
        params.clinicId,
        params.action,
        params.outcome,
        params.requestId,
        params.clientIp,
        JSON.stringify(clean),
      ],
    );
  }

  private async insertSecurityEvent(
    client: pg.PoolClient,
    params: {
      eventType: string;
      severity: "low" | "medium" | "high" | "critical";
      actorUserId: string;
      clinicId: string | null;
      requestId: string;
      clientIp: string | null;
      details?: Record<string, unknown>;
    },
  ): Promise<void> {
    const clean = sanitizeAuditMetadata(params.details);
    await client.query(
      `
      INSERT INTO public.security_events (
        event_type, severity, actor_user_id, clinic_id, client_ip, request_id, details_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
      `,
      [
        params.eventType,
        params.severity,
        params.actorUserId,
        params.clinicId,
        params.clientIp,
        params.requestId,
        JSON.stringify(clean),
      ],
    );
  }

  async getDoctorContext(userId: string): Promise<DoctorAccountContext> {
    const pool = await this.getPool();
    const profRes = await pool.query<{
      user_id: string;
      full_name: string;
      registration_number: string;
      discipline: "medical" | "dental";
      specialty: string;
      verification_status: "pending" | "verified" | "suspended";
    }>(
      `
      SELECT user_id, full_name, registration_number, discipline, specialty, verification_status
      FROM public.doctor_profiles
      WHERE user_id = $1
      LIMIT 1
      `,
      [userId],
    );
    const profile = profRes.rows[0] ?? null;
    if (!profile) {
      return { profile: null, memberships: [], activeSession: null };
    }

    const memRes = await pool.query<{
      membership_id: string;
      clinic_id: string;
      clinic_slug: string;
      clinic_code: string;
      clinic_name: string;
      city: string;
      state: string;
      clinic_status: string;
      membership_status: string;
      role_code: string;
    }>(
      `
      SELECT
        cm.id AS membership_id,
        c.id AS clinic_id,
        c.slug AS clinic_slug,
        c.clinic_code,
        c.name AS clinic_name,
        c.city,
        c.state,
        c.status AS clinic_status,
        cm.status AS membership_status,
        cm.role_code
      FROM public.clinic_memberships cm
      JOIN public.clinics c ON c.id = cm.clinic_id
      WHERE cm.user_id = $1
        AND cm.role_code = 'doctor'
      ORDER BY c.name COLLATE "C" ASC
      `,
      [userId],
    );

    const sessRes = await pool.query<{
      clinic_id: string;
      clinic_slug: string;
      clinic_code: string;
      clinic_name: string;
      city: string;
      state: string;
      session_version: number;
      acquired_at: Date | string;
      last_seen_at: Date | string;
      expires_at: Date | string;
    }>(
      `
      SELECT
        s.clinic_id,
        c.slug AS clinic_slug,
        c.clinic_code,
        c.name AS clinic_name,
        c.city,
        c.state,
        s.session_version,
        s.acquired_at,
        s.last_seen_at,
        s.expires_at
      FROM public.doctor_active_clinic_sessions s
      JOIN public.clinics c ON c.id = s.clinic_id
      JOIN public.clinic_memberships cm
        ON cm.clinic_id = s.clinic_id AND cm.user_id = s.user_id
      WHERE s.user_id = $1
        AND s.released_at IS NULL
        AND s.expires_at > now()
        AND cm.status = 'active'
        AND c.status = 'active'
      LIMIT 1
      `,
      [userId],
    );
    const active = sessRes.rows[0];
    return {
      profile,
      memberships: memRes.rows,
      activeSession: active
        ? {
            clinic_id: active.clinic_id,
            clinic_slug: active.clinic_slug,
            clinic_code: active.clinic_code,
            clinic_name: active.clinic_name,
            city: active.city,
            state: active.state,
            session_version: active.session_version,
            acquired_at: toIso(active.acquired_at),
            last_seen_at: toIso(active.last_seen_at),
            expires_at: toIso(active.expires_at),
          }
        : null,
    };
  }

  async startClinicSession(params: {
    userId: string;
    targetClinicId?: string;
    targetClinicSlug?: string;
    sessionTokenHash: string;
    requestId: string;
    clientIp: string | null;
    leaseMinutes?: number;
  }): Promise<DoctorActiveClinicSessionDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    const leaseMinutes = params.leaseMinutes ?? DOCTOR_SESSION_LEASE_MINUTES;

    try {
      await client.query("BEGIN");
      // Serialize concurrent clinic-session acquisitions per doctor inside PostgreSQL
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `doctor_clinic_session:${params.userId}`,
      ]);

      // 1. Verify doctor account is verified (zero self-elevation)
      const docRes = await client.query<{ verification_status: string }>(
        "SELECT verification_status FROM public.doctor_profiles WHERE user_id = $1 LIMIT 1",
        [params.userId],
      );
      const doc = docRes.rows[0];
      if (!doc || doc.verification_status !== "verified") {
        await client.query("ROLLBACK");
        throw new DoctorAccessError(
          403,
          "DOCTOR_NOT_VERIFIED",
          "Verified doctor account required",
          "Only verified Namma Arogya doctors can start a clinic session.",
        );
      }

      // 2. Resolve & verify active doctor membership in target clinic
      const targetRes = params.targetClinicId
        ? await client.query<{
            clinic_id: string;
            clinic_slug: string;
            clinic_code: string;
            clinic_name: string;
            city: string;
            state: string;
            clinic_status: string;
            membership_status: string;
          }>(
            `
            SELECT
              c.id AS clinic_id, c.slug AS clinic_slug, c.clinic_code, c.name AS clinic_name,
              c.city, c.state, c.status AS clinic_status, cm.status AS membership_status
            FROM public.clinic_memberships cm
            JOIN public.clinics c ON c.id = cm.clinic_id
            WHERE cm.user_id = $1 AND cm.role_code = 'doctor' AND c.id = $2
            LIMIT 1
            `,
            [params.userId, params.targetClinicId],
          )
        : await client.query<{
            clinic_id: string;
            clinic_slug: string;
            clinic_code: string;
            clinic_name: string;
            city: string;
            state: string;
            clinic_status: string;
            membership_status: string;
          }>(
            `
            SELECT
              c.id AS clinic_id, c.slug AS clinic_slug, c.clinic_code, c.name AS clinic_name,
              c.city, c.state, c.status AS clinic_status, cm.status AS membership_status
            FROM public.clinic_memberships cm
            JOIN public.clinics c ON c.id = cm.clinic_id
            WHERE cm.user_id = $1 AND cm.role_code = 'doctor' AND c.slug = $2
            LIMIT 1
            `,
            [params.userId, params.targetClinicSlug ?? ""],
          );

      const target = targetRes.rows[0];
      if (!target || target.membership_status !== "active" || target.clinic_status !== "active") {
        await client.query("ROLLBACK");
        throw new DoctorAccessError(
          403,
          "CLINIC_MEMBERSHIP_REQUIRED",
          "Active clinic affiliation required",
          "You do not hold an active doctor affiliation for the selected clinic.",
        );
      }

      // 3. Check existing active clinic session (FOR UPDATE)
      const existingRes = await client.query<{
        clinic_id: string;
        clinic_slug: string;
        clinic_code: string;
        clinic_name: string;
        session_version: number;
        expires_at: Date | string;
        released_at: Date | string | null;
        is_active: boolean;
      }>(
        `
        SELECT
          s.clinic_id,
          c.slug AS clinic_slug,
          c.clinic_code,
          c.name AS clinic_name,
          s.session_version,
          s.expires_at,
          s.released_at,
          (s.released_at IS NULL AND s.expires_at > now()) AS is_active
        FROM public.doctor_active_clinic_sessions s
        JOIN public.clinics c ON c.id = s.clinic_id
        WHERE s.user_id = $1
        FOR UPDATE OF s
        `,
        [params.userId],
      );

      const existing = existingRes.rows[0];
      if (existing && existing.is_active && existing.clinic_id !== target.clinic_id) {
        // DOC-01 MANDATORY DENY: Another clinic session is active! Commit audit + security event,
        // NEVER overwrite Clinic A's active session!
        await this.insertAudit(client, {
          actorUserId: params.userId,
          clinicId: target.clinic_id,
          action: "doctor.clinic_session.denied",
          outcome: "denied",
          requestId: params.requestId,
          clientIp: params.clientIp,
          metadata: {
            reason: "active_clinic_session_exists",
            active_clinic_id: existing.clinic_id,
            requested_clinic_id: target.clinic_id,
          },
        });
        await this.insertSecurityEvent(client, {
          eventType: "doctor_second_clinic_login_denied",
          severity: "medium",
          actorUserId: params.userId,
          clinicId: target.clinic_id,
          requestId: params.requestId,
          clientIp: params.clientIp,
          details: {
            active_clinic_id: existing.clinic_id,
            requested_clinic_id: target.clinic_id,
          },
        });
        await client.query("COMMIT");
        throw new DoctorSessionConflictError(
          existing.clinic_id,
          existing.clinic_slug,
          existing.clinic_name,
          toIso(existing.expires_at),
        );
      }

      // 4. Same clinic active -> slide lease; otherwise acquire fresh clinic lease
      const nextRes = await client.query<{
        session_version: number;
        acquired_at: Date | string;
        last_seen_at: Date | string;
        expires_at: Date | string;
      }>(
        `
        INSERT INTO public.doctor_active_clinic_sessions (
          user_id, clinic_id, session_token_hash, session_version,
          acquired_at, last_seen_at, expires_at, released_at
        )
        VALUES (
          $1, $2, $3, 1,
          now(), now(), now() + make_interval(mins => $4), NULL
        )
        ON CONFLICT (user_id) DO UPDATE SET
          clinic_id = EXCLUDED.clinic_id,
          session_token_hash = EXCLUDED.session_token_hash,
          session_version = CASE
            WHEN public.doctor_active_clinic_sessions.clinic_id = EXCLUDED.clinic_id
             AND public.doctor_active_clinic_sessions.released_at IS NULL
             AND public.doctor_active_clinic_sessions.expires_at > now()
            THEN public.doctor_active_clinic_sessions.session_version
            ELSE public.doctor_active_clinic_sessions.session_version + 1
          END,
          acquired_at = CASE
            WHEN public.doctor_active_clinic_sessions.clinic_id = EXCLUDED.clinic_id
             AND public.doctor_active_clinic_sessions.released_at IS NULL
             AND public.doctor_active_clinic_sessions.expires_at > now()
            THEN public.doctor_active_clinic_sessions.acquired_at
            ELSE now()
          END,
          last_seen_at = now(),
          expires_at = now() + make_interval(mins => $4),
          released_at = NULL
        RETURNING session_version, acquired_at, last_seen_at, expires_at
        `,
        [params.userId, target.clinic_id, params.sessionTokenHash, leaseMinutes],
      );
      const row = nextRes.rows[0]!;

      await this.insertAudit(client, {
        actorUserId: params.userId,
        clinicId: target.clinic_id,
        action: "doctor.clinic_session.start",
        outcome: "success",
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: {
          session_version: row.session_version,
          reused_same_clinic: Boolean(
            existing && existing.is_active && existing.clinic_id === target.clinic_id,
          ),
        },
      });
      await client.query("COMMIT");

      return {
        clinic_id: target.clinic_id,
        clinic_slug: target.clinic_slug,
        clinic_code: target.clinic_code,
        clinic_name: target.clinic_name,
        city: target.city,
        state: target.state,
        session_version: row.session_version,
        acquired_at: toIso(row.acquired_at),
        last_seen_at: toIso(row.last_seen_at),
        expires_at: toIso(row.expires_at),
      };
    } catch (err) {
      if (!(err instanceof DoctorSessionConflictError)) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async endClinicSession(params: {
    userId: string;
    onlyIfTokenHash?: string;
    requestId: string;
    clientIp: string | null;
    reason: string;
  }): Promise<{ released: boolean; clinic_id: string | null }> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `doctor_clinic_session:${params.userId}`,
      ]);

      const res = params.onlyIfTokenHash
        ? await client.query<{ clinic_id: string }>(
            `
            UPDATE public.doctor_active_clinic_sessions
            SET released_at = now(), expires_at = LEAST(expires_at, now())
            WHERE user_id = $1
              AND released_at IS NULL
              AND session_token_hash = $2
            RETURNING clinic_id
            `,
            [params.userId, params.onlyIfTokenHash],
          )
        : await client.query<{ clinic_id: string }>(
            `
            UPDATE public.doctor_active_clinic_sessions
            SET released_at = now(), expires_at = LEAST(expires_at, now())
            WHERE user_id = $1
              AND released_at IS NULL
            RETURNING clinic_id
            `,
            [params.userId],
          );

      const releasedRow = res.rows[0];
      if (releasedRow) {
        await this.insertAudit(client, {
          actorUserId: params.userId,
          clinicId: releasedRow.clinic_id,
          action: "doctor.clinic_session.end",
          outcome: "success",
          requestId: params.requestId,
          clientIp: params.clientIp,
          metadata: { reason: params.reason },
        });
      }
      await client.query("COMMIT");
      return {
        released: Boolean(releasedRow),
        clinic_id: releasedRow?.clinic_id ?? null,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async requireActiveClinicWorkspace(params: {
    userId: string;
    clinicIdOrSlug: string;
    requestId: string;
    clientIp: string | null;
    leaseMinutes?: number;
  }): Promise<{
    doctor: DoctorProfileDTO;
    activeSession: DoctorActiveClinicSessionDTO;
  }> {
    const pool = await this.getPool();
    const leaseMinutes = params.leaseMinutes ?? DOCTOR_SESSION_LEASE_MINUTES;

    const ctx = await this.getDoctorContext(params.userId);
    if (!ctx.profile || ctx.profile.verification_status !== "verified") {
      throw new DoctorAccessError(
        403,
        "DOCTOR_NOT_VERIFIED",
        "Verified doctor account required",
        "Only verified Namma Arogya doctors can access a clinic workspace.",
      );
    }

    if (!ctx.activeSession) {
      throw new DoctorAccessError(
        403,
        "ACTIVE_CLINIC_SESSION_REQUIRED",
        "Active clinic session required",
        "Select and activate a clinic shift before accessing the Doctor Portal.",
      );
    }

    const isUuid = UUID_RE.test(params.clinicIdOrSlug);
    const matchesClinic = isUuid
      ? ctx.activeSession.clinic_id === params.clinicIdOrSlug
      : ctx.activeSession.clinic_slug === params.clinicIdOrSlug;

    if (!matchesClinic) {
      throw new DoctorAccessError(
        403,
        "ACTIVE_CLINIC_MISMATCH",
        "Different clinic session active",
        `Your active session is at ${ctx.activeSession.clinic_name}. End that session before switching clinics.`,
      );
    }

    // Slide the 30-minute idle lease cleanly on active doctor workspace usage
    const slid = await pool.query<{ last_seen_at: Date | string; expires_at: Date | string }>(
      `
      UPDATE public.doctor_active_clinic_sessions
      SET last_seen_at = now(), expires_at = now() + make_interval(mins => $2)
      WHERE user_id = $1 AND clinic_id = $3 AND released_at IS NULL AND expires_at > now()
      RETURNING last_seen_at, expires_at
      `,
      [params.userId, leaseMinutes, ctx.activeSession.clinic_id],
    );
    const updatedTimes = slid.rows[0];
    return {
      doctor: ctx.profile,
      activeSession: {
        ...ctx.activeSession,
        last_seen_at: updatedTimes ? toIso(updatedTimes.last_seen_at) : ctx.activeSession.last_seen_at,
        expires_at: updatedTimes ? toIso(updatedTimes.expires_at) : ctx.activeSession.expires_at,
      },
    };
  }
}
