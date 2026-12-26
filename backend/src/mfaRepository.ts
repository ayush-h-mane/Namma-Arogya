/**
 * PostgreSQL 17 Repository for Doctor TOTP MFA (AAL2) & Session Elevation (Slice 6).
 *
 * Security invariants:
 * - Secrets encrypted at rest via AES-256-GCM (`mfaTotp.ts`).
 * - Recovery codes stored strictly as salted scrypt hashes and burned on first use.
 * - Every enrollment, verification, failure, recovery-code use, and out-of-band reset is audited
 *   in `public.audit_logs` / `public.security_events` with zero secrets or OTP codes.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecretBase32,
  hashRecoveryCode,
  verifyRecoveryCodeHash,
  verifyTotpCode,
} from "./mfaTotp.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export interface MfaFactorSummaryDTO {
  readonly id: string;
  readonly factor_type: "totp";
  readonly status: "pending" | "verified" | "revoked";
  readonly friendly_name: string;
}

export interface MfaStatusDTO {
  readonly aal: "aal1" | "aal2";
  readonly mfa_enforced_by_role: boolean;
  readonly mfa_required: boolean;
  readonly enrollment_required: boolean;
  readonly factors: MfaFactorSummaryDTO[];
  readonly remaining_recovery_codes: number;
}

export interface MfaEnrollOutcomeDTO {
  readonly factor_id: string;
  readonly friendly_name: string;
  readonly secret_base32: string;
  readonly otpauth_uri: string;
}

export interface MfaVerifyOutcomeDTO {
  readonly aal: "aal2";
  readonly factor_id: string;
  readonly newly_enrolled: boolean;
  readonly used_recovery_code: boolean;
  readonly recovery_codes?: string[];
  readonly remaining_recovery_codes: number;
  readonly expires_at: string;
}

export class MfaError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly title: string,
    message: string,
  ) {
    super(message);
    this.name = "MfaError";
  }
}

export interface MfaRepository {
  getStatus(params: {
    userId: string;
    isVerifiedDoctor: boolean;
    isPrivilegedRole?: boolean;
    sessionTokenHash: string;
    enforceDoctorMfa: boolean;
    enforcePrivilegedMfa?: boolean;
  }): Promise<MfaStatusDTO>;

  startEnrollment(params: {
    userId: string;
    email: string;
    friendlyName?: string;
    roleScope?: "doctor" | "privileged";
    requestId: string;
    clientIp: string | null;
  }): Promise<MfaEnrollOutcomeDTO>;

  verifyCode(params: {
    userId: string;
    factorId?: string;
    code: string;
    sessionTokenHash: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<MfaVerifyOutcomeDTO>;

  revokeSessionElevation(params: {
    userId: string;
    sessionTokenHash?: string;
  }): Promise<void>;
}

const AAL2_ELEVATION_HOURS = 8;

export class PostgresMfaRepository implements MfaRepository {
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

  async getStatus(params: {
    userId: string;
    isVerifiedDoctor: boolean;
    isPrivilegedRole?: boolean;
    sessionTokenHash: string;
    enforceDoctorMfa: boolean;
    enforcePrivilegedMfa?: boolean;
  }): Promise<MfaStatusDTO> {
    const privilegedActive = Boolean(params.enforcePrivilegedMfa && params.isPrivilegedRole);
    if (!params.isVerifiedDoctor && !privilegedActive) {
      return {
        aal: "aal1",
        mfa_enforced_by_role: false,
        mfa_required: false,
        enrollment_required: false,
        factors: [],
        remaining_recovery_codes: 0,
      };
    }

    const pool = await this.getPool();
    const factorsTable = params.isVerifiedDoctor
      ? "public.doctor_mfa_factors"
      : "public.privileged_mfa_factors";
    const sessionsTable = params.isVerifiedDoctor
      ? "public.doctor_mfa_sessions"
      : "public.privileged_mfa_sessions";

    const factorsRes = await pool.query<{
      id: string;
      factor_type: "totp";
      status: "pending" | "verified" | "revoked";
      friendly_name: string;
      recovery_code_hashes: string[];
    }>(
      `select id, factor_type, status, friendly_name, recovery_code_hashes
       from ${factorsTable}
       where user_id = $1 and status in ('pending', 'verified')
       order by case when status = 'verified' then 0 else 1 end, created_at desc`,
      [params.userId],
    );

    const verifiedFactor = factorsRes.rows.find((f) => f.status === "verified");
    const sessionRes = verifiedFactor
      ? await pool.query<{ id: string }>(
          `select id
           from ${sessionsTable}
           where user_id = $1
             and factor_id = $2
             and session_token_hash = $3
             and revoked_at is null
             and expires_at > now()
           limit 1`,
          [params.userId, verifiedFactor.id, params.sessionTokenHash],
        )
      : { rows: [] };

    const isElevated = sessionRes.rows.length > 0;
    const roleEnforces =
      (params.isVerifiedDoctor && params.enforceDoctorMfa) || privilegedActive;
    const mustCompleteMfa = Boolean(verifiedFactor) || roleEnforces;

    return {
      aal: isElevated ? "aal2" : "aal1",
      mfa_enforced_by_role: mustCompleteMfa,
      mfa_required: mustCompleteMfa && !isElevated,
      enrollment_required: roleEnforces && !verifiedFactor,
      factors: factorsRes.rows.map((f) => ({
        id: f.id,
        factor_type: f.factor_type,
        status: f.status,
        friendly_name: f.friendly_name,
      })),
      remaining_recovery_codes: Array.isArray(verifiedFactor?.recovery_code_hashes)
        ? verifiedFactor.recovery_code_hashes.length
        : 0,
    };
  }

  async startEnrollment(params: {
    userId: string;
    email: string;
    friendlyName?: string;
    roleScope?: "doctor" | "privileged";
    requestId: string;
    clientIp: string | null;
  }): Promise<MfaEnrollOutcomeDTO> {
    const useDoctorTables = (params.roleScope ?? "doctor") === "doctor";
    const factorsTable = useDoctorTables
      ? "public.doctor_mfa_factors"
      : "public.privileged_mfa_factors";
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const existingVerified = await client.query<{ id: string }>(
        `select id from ${factorsTable} where user_id = $1 and status = 'verified' limit 1`,
        [params.userId],
      );
      if (existingVerified.rows.length > 0) {
        throw new MfaError(
          409,
          "MFA_ALREADY_ENROLLED",
          "Authenticator already enrolled",
          "An active TOTP authenticator is already verified for this account.",
        );
      }

      // Replace any abandoned pending enrollments
      await client.query(
        `update ${factorsTable}
         set status = 'revoked', revoked_at = now(), updated_at = now()
         where user_id = $1 and status = 'pending'`,
        [params.userId],
      );

      const secretBase32 = generateTotpSecretBase32();
      const ciphertext = encryptTotpSecret(secretBase32);
      const friendlyName = (params.friendlyName?.trim() || "Authenticator App").slice(0, 80);

      const inserted = await client.query<{ id: string }>(
        `insert into ${factorsTable}
           (user_id, factor_type, friendly_name, secret_ciphertext, status)
         values ($1, 'totp', $2, $3, 'pending')
         returning id`,
        [params.userId, friendlyName, ciphertext],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, 'doctor.mfa.enroll_start', 'doctor_mfa_factor', $2, 'success', $3, $4, $5::jsonb)`,
        [
          params.userId,
          inserted.rows[0]!.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(sanitizeAuditMetadata({ factor_type: "totp" })),
        ],
      );

      await client.query("commit");
      return {
        factor_id: inserted.rows[0]!.id,
        friendly_name: friendlyName,
        secret_base32: secretBase32,
        otpauth_uri: buildOtpAuthUri({
          accountEmail: params.email,
          secretBase32,
        }),
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async verifyCode(params: {
    userId: string;
    factorId?: string;
    code: string;
    sessionTokenHash: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<MfaVerifyOutcomeDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await client.query("begin");
      let usingDoctorTable = true;
      let factorRes = await client.query<{
        id: string;
        secret_ciphertext: string;
        status: "pending" | "verified" | "revoked";
        last_used_step: string | null;
        recovery_code_hashes: string[];
      }>(
        params.factorId
          ? `select id, secret_ciphertext, status, last_used_step, recovery_code_hashes
             from public.doctor_mfa_factors
             where id = $1::uuid and user_id = $2 and status in ('pending', 'verified')
             for update`
          : `select id, secret_ciphertext, status, last_used_step, recovery_code_hashes
             from public.doctor_mfa_factors
             where user_id = $1 and status in ('verified', 'pending')
             order by case when status = 'verified' then 0 else 1 end, created_at desc
             limit 1
             for update`,
        params.factorId ? [params.factorId, params.userId] : [params.userId],
      );

      if (!factorRes.rows[0]) {
        usingDoctorTable = false;
        factorRes = await client.query<{
          id: string;
          secret_ciphertext: string;
          status: "pending" | "verified" | "revoked";
          last_used_step: string | null;
          recovery_code_hashes: string[];
        }>(
          params.factorId
            ? `select id, secret_ciphertext, status, last_used_step, recovery_code_hashes
               from public.privileged_mfa_factors
               where id = $1::uuid and user_id = $2 and status in ('pending', 'verified')
               for update`
            : `select id, secret_ciphertext, status, last_used_step, recovery_code_hashes
               from public.privileged_mfa_factors
               where user_id = $1 and status in ('verified', 'pending')
               order by case when status = 'verified' then 0 else 1 end, created_at desc
               limit 1
               for update`,
          params.factorId ? [params.factorId, params.userId] : [params.userId],
        );
      }

      const factorsTable = usingDoctorTable
        ? "public.doctor_mfa_factors"
        : "public.privileged_mfa_factors";
      const sessionsTable = usingDoctorTable
        ? "public.doctor_mfa_sessions"
        : "public.privileged_mfa_sessions";

      const factor = factorRes.rows[0];
      if (!factor) {
        throw new MfaError(
          404,
          "MFA_FACTOR_NOT_FOUND",
          "MFA authenticator not enrolled",
          "Enroll a TOTP authenticator app before verifying your session.",
        );
      }

      const secretBase32 = decryptTotpSecret(factor.secret_ciphertext);
      const lastUsedStep = factor.last_used_step !== null ? Number(factor.last_used_step) : null;
      const totpCheck = verifyTotpCode({
        secretBase32,
        code: params.code,
        lastUsedStep,
      });

      let usedRecoveryCode = false;
      let updatedHashes = Array.isArray(factor.recovery_code_hashes)
        ? [...factor.recovery_code_hashes]
        : [];

      if (!totpCheck.valid && factor.status === "verified") {
        const matchIdx = updatedHashes.findIndex((h) => verifyRecoveryCodeHash(params.code, h));
        if (matchIdx >= 0) {
          usedRecoveryCode = true;
          updatedHashes.splice(matchIdx, 1);
        }
      }

      if (!totpCheck.valid && !usedRecoveryCode) {
        await client.query(
          `insert into public.security_events
             (event_type, severity, actor_user_id, request_id, client_ip, details_json)
           values ('doctor.mfa.verify_failed', 'medium', $1, $2, $3, $4::jsonb)`,
          [
            params.userId,
            params.requestId,
            params.clientIp,
            JSON.stringify(sanitizeAuditMetadata({ factor_id: factor.id })),
          ],
        );
        await client.query("commit");
        throw new MfaError(
          401,
          "INVALID_MFA_CODE",
          "Verification code rejected",
          "The 6-digit authenticator code or recovery code is invalid or already used. Wait for the next code and try again.",
        );
      }

      let newlyEnrolled = false;
      let issuedRecoveryCodes: string[] | undefined;

      if (factor.status === "pending") {
        newlyEnrolled = true;
        issuedRecoveryCodes = generateRecoveryCodes(8);
        updatedHashes = issuedRecoveryCodes.map((c) => hashRecoveryCode(c));
        await client.query(
          `update ${factorsTable}
           set status = 'verified',
               verified_at = now(),
               last_used_step = $2,
               recovery_code_hashes = $3::jsonb,
               updated_at = now()
           where id = $1::uuid`,
          [factor.id, totpCheck.matchedStep, JSON.stringify(updatedHashes)],
        );
      } else if (usedRecoveryCode) {
        await client.query(
          `update ${factorsTable}
           set recovery_code_hashes = $2::jsonb, updated_at = now()
           where id = $1::uuid`,
          [factor.id, JSON.stringify(updatedHashes)],
        );
      } else {
        await client.query(
          `update ${factorsTable}
           set last_used_step = $2, updated_at = now()
           where id = $1::uuid`,
          [factor.id, totpCheck.matchedStep],
        );
      }

      // Bind AAL2 elevation strictly to this session cookie hash
      await client.query(
        `update ${sessionsTable}
         set revoked_at = now()
         where user_id = $1 and session_token_hash = $2 and revoked_at is null`,
        [params.userId, params.sessionTokenHash],
      );

      const expiresAt = new Date(Date.now() + AAL2_ELEVATION_HOURS * 3600_000).toISOString();
      await client.query(
        `insert into ${sessionsTable}
           (user_id, factor_id, session_token_hash, expires_at)
         values ($1, $2::uuid, $3, $4::timestamptz)`,
        [params.userId, factor.id, params.sessionTokenHash, expiresAt],
      );

      await client.query(
        `insert into public.audit_logs
           (request_contour, actor_user_id, action, resource_type, resource_id, outcome, request_id, client_ip, metadata_json)
         values ('tenant_staff', $1, $2, 'doctor_mfa_factor', $3, 'success', $4, $5, $6::jsonb)`,
        [
          params.userId,
          newlyEnrolled
            ? "doctor.mfa.enrolled"
            : usedRecoveryCode
              ? "doctor.mfa.recovery_code_used"
              : "doctor.mfa.verified",
          factor.id,
          params.requestId,
          params.clientIp,
          JSON.stringify(
            sanitizeAuditMetadata({
              newly_enrolled: newlyEnrolled,
              used_recovery_code: usedRecoveryCode,
              remaining_recovery_codes: updatedHashes.length,
            }),
          ),
        ],
      );

      await client.query("commit");
      return {
        aal: "aal2",
        factor_id: factor.id,
        newly_enrolled: newlyEnrolled,
        used_recovery_code: usedRecoveryCode,
        ...(issuedRecoveryCodes ? { recovery_codes: issuedRecoveryCodes } : {}),
        remaining_recovery_codes: updatedHashes.length,
        expires_at: expiresAt,
      };
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async revokeSessionElevation(params: {
    userId: string;
    sessionTokenHash?: string;
  }): Promise<void> {
    const pool = await this.getPool();
    if (params.sessionTokenHash) {
      await Promise.all([
        pool.query(
          `update public.doctor_mfa_sessions
           set revoked_at = now()
           where user_id = $1 and session_token_hash = $2 and revoked_at is null`,
          [params.userId, params.sessionTokenHash],
        ),
        pool.query(
          `update public.privileged_mfa_sessions
           set revoked_at = now()
           where user_id = $1 and session_token_hash = $2 and revoked_at is null`,
          [params.userId, params.sessionTokenHash],
        ).catch(() => undefined),
      ]);
    } else {
      await Promise.all([
        pool.query(
          `update public.doctor_mfa_sessions
           set revoked_at = now()
           where user_id = $1 and revoked_at is null`,
          [params.userId],
        ),
        pool.query(
          `update public.privileged_mfa_sessions
           set revoked_at = now()
           where user_id = $1 and revoked_at is null`,
          [params.userId],
        ).catch(() => undefined),
      ]);
    }
  }
}
