/**
 * Cross-Portal Account Profile & Verified Avatar Image Repository (PostgreSQL 17).
 *
 * Supports all 10 isolated portals (`patients`, `doctor_profiles`, `staff_profiles`,
 * `insurer_profiles`, and generic authenticated accounts) with:
 * - 100% positional `$1, $2` parameterized SQL.
 * - Magic-byte validated JPEG/PNG/WebP images capped at 180 KB.
 * - Zero-PHI immutable `audit_logs` records (`request_contour = 'auth_discovery'`).
 */

import type pg from "pg";

import { getSharedPool } from "./repository.js";
import { sanitizeAuditMetadata } from "./schemas.js";

export type AllowedAvatarMime = "image/jpeg" | "image/png" | "image/webp";

export interface ProfileAvatarDTO {
  readonly has_avatar: boolean;
  readonly mime_type: AllowedAvatarMime | null;
  readonly avatar_data_url: string | null;
  readonly updated_at: string | null;
}

export interface AccountProfileDTO {
  readonly user_id: string;
  readonly email: string;
  readonly full_name: string;
  readonly contact_phone: string;
  readonly avatar_data_url: string | null;
  readonly avatar_mime_type: AllowedAvatarMime | null;
  readonly avatar_updated_at: string | null;
}

export interface ProfileAvatarRepository {
  getAccountProfile(params: {
    userId: string;
    email: string;
    fallbackName?: string | null;
  }): Promise<AccountProfileDTO>;
  updateAccountProfile(params: {
    userId: string;
    email: string;
    fullName?: string;
    contactPhone?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AccountProfileDTO>;
  getAvatar(userId: string): Promise<ProfileAvatarDTO>;
  upsertAvatar(params: {
    userId: string;
    mimeType: AllowedAvatarMime;
    imageBase64: string;
    byteSize: number;
    sha256Hex: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ProfileAvatarDTO>;
  deleteAvatar(params: {
    userId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ProfileAvatarDTO>;
}

interface AvatarRow {
  mime_type: string;
  image_base64: string;
  updated_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapAvatarRow(row: AvatarRow | undefined): ProfileAvatarDTO {
  if (!row) {
    return {
      has_avatar: false,
      mime_type: null,
      avatar_data_url: null,
      updated_at: null,
    };
  }
  const mime = (
    row.mime_type === "image/png" || row.mime_type === "image/webp" ? row.mime_type : "image/jpeg"
  ) as AllowedAvatarMime;
  return {
    has_avatar: true,
    mime_type: mime,
    avatar_data_url: `data:${mime};base64,${row.image_base64}`,
    updated_at: toIso(row.updated_at),
  };
}

export class PostgresProfileAvatarRepository implements ProfileAvatarRepository {
  private getPool(): Promise<pg.Pool> {
    return getSharedPool();
  }

  private async beginForUser(client: pg.PoolClient, userId: string): Promise<void> {
    await client.query("BEGIN");
    // Transaction-local so the avatar policy sees this owner only until commit/rollback.
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
  }

  private async insertAudit(
    client: pg.PoolClient,
    params: {
      actorUserId: string;
      action: string;
      resourceType: string;
      resourceId: string;
      requestId: string;
      clientIp: string | null;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    const cleanMeta = sanitizeAuditMetadata(params.metadata);
    await client.query(
      `
      INSERT INTO public.audit_logs (
        request_contour, actor_user_id, action,
        resource_type, resource_id, outcome, request_id, client_ip, metadata_json
      ) VALUES ('auth_discovery', $1, $2, $3, $4, 'success', $5, $6, $7::jsonb)
      `,
      [
        params.actorUserId,
        params.action,
        params.resourceType,
        // Auth keys are opaque text. Only UUIDs fit audit_logs.resource_id.
        // actor_user_id always retains the authenticated owner of this self-service action.
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.resourceId)
          ? params.resourceId : null,
        params.requestId,
        params.clientIp,
        JSON.stringify(cleanMeta),
      ],
    );
  }

  async getAvatar(userId: string): Promise<ProfileAvatarDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await this.beginForUser(client, userId);
      const res = await client.query<AvatarRow>(
        "SELECT mime_type, image_base64, updated_at FROM public.user_profile_avatars WHERE user_id = $1",
        [userId],
      );
      await client.query("COMMIT");
      return mapAvatarRow(res.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getAccountProfile(params: {
    userId: string;
    email: string;
    fallbackName?: string | null;
  }): Promise<AccountProfileDTO> {
    const pool = await this.getPool();
    const [patRes, docRes, staffRes, insRes, avatar] = await Promise.all([
      pool.query<{ full_name: string; contact_number: string }>(
        `SELECT full_name, contact_number FROM public.patients WHERE user_id = $1 LIMIT 1`,
        [params.userId],
      ),
      pool.query<{ full_name: string }>(
        `SELECT full_name FROM public.doctor_profiles WHERE user_id = $1 LIMIT 1`,
        [params.userId],
      ),
      pool.query<{ full_name: string; contact_phone: string }>(
        `SELECT full_name, contact_phone FROM public.staff_profiles WHERE user_id = $1 LIMIT 1`,
        [params.userId],
      ),
      pool.query<{ underwriter_full_name: string; contact_phone: string }>(
        `SELECT underwriter_full_name, contact_phone FROM public.insurer_profiles WHERE user_id = $1 LIMIT 1`,
        [params.userId],
      ),
      this.getAvatar(params.userId),
    ]);


    const fullName =
      patRes.rows[0]?.full_name ??
      docRes.rows[0]?.full_name ??
      staffRes.rows[0]?.full_name ??
      insRes.rows[0]?.underwriter_full_name ??
      params.fallbackName ??
      params.email.split("@")[0] ??
      "User";
    const contactPhone =
      patRes.rows[0]?.contact_number ??
      staffRes.rows[0]?.contact_phone ??
      insRes.rows[0]?.contact_phone ??
      "";

    return {
      user_id: params.userId,
      email: params.email,
      full_name: fullName,
      contact_phone: contactPhone,
      avatar_data_url: avatar.avatar_data_url,
      avatar_mime_type: avatar.mime_type,
      avatar_updated_at: avatar.updated_at,
    };
  }

  async updateAccountProfile(params: {
    userId: string;
    email: string;
    fullName?: string;
    contactPhone?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AccountProfileDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await this.beginForUser(client, params.userId);
      const updatedFields: string[] = [];

      if (params.fullName !== undefined) {
        updatedFields.push("full_name");
        await client.query(
          `UPDATE public.patients SET full_name = $2, updated_at = now() WHERE user_id = $1`,
          [params.userId, params.fullName],
        );
        await client.query(
          `UPDATE public.doctor_profiles SET full_name = $2, updated_at = now() WHERE user_id = $1`,
          [params.userId, params.fullName],
        );
        await client.query(
          `UPDATE public.staff_profiles SET full_name = $2, updated_at = now() WHERE user_id = $1`,
          [params.userId, params.fullName],
        );
        await client.query(
          `UPDATE public.insurer_profiles SET underwriter_full_name = $2, updated_at = now() WHERE user_id = $1`,
          [params.userId, params.fullName],
        );
      }

      if (params.contactPhone !== undefined) {
        updatedFields.push("contact_phone");
        if (params.contactPhone.length >= 10) {
          await client.query(
            `UPDATE public.patients SET contact_number = $2, updated_at = now() WHERE user_id = $1`,
            [params.userId, params.contactPhone],
          );
        }
        await client.query(
          `UPDATE public.staff_profiles SET contact_phone = $2, updated_at = now() WHERE user_id = $1`,
          [params.userId, params.contactPhone],
        );
        await client.query(
          `UPDATE public.insurer_profiles SET contact_phone = $2, updated_at = now() WHERE user_id = $1`,
          [params.userId, params.contactPhone],
        );
      }

      await this.insertAudit(client, {
        actorUserId: params.userId,
        action: "profile.account.updated",
        resourceType: "user_profile",
        resourceId: params.userId,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { updated_fields: updatedFields },
      });

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

    return this.getAccountProfile({
      userId: params.userId,
      email: params.email,
      fallbackName: params.fullName,
    });
  }

  async upsertAvatar(params: {
    userId: string;
    mimeType: AllowedAvatarMime;
    imageBase64: string;
    byteSize: number;
    sha256Hex: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ProfileAvatarDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await this.beginForUser(client, params.userId);
      const res = await client.query<AvatarRow>(
        `
        INSERT INTO public.user_profile_avatars (
          user_id, mime_type, image_base64, byte_size, sha256_hex, updated_at
        ) VALUES ($1, $2, $3, $4, $5, now())
        ON CONFLICT (user_id) DO UPDATE SET
          mime_type = EXCLUDED.mime_type,
          image_base64 = EXCLUDED.image_base64,
          byte_size = EXCLUDED.byte_size,
          sha256_hex = EXCLUDED.sha256_hex,
          updated_at = now()
        RETURNING mime_type, image_base64, updated_at
        `,
        [params.userId, params.mimeType, params.imageBase64, params.byteSize, params.sha256Hex],
      );

      await this.insertAudit(client, {
        actorUserId: params.userId,
        action: "profile.avatar.updated",
        resourceType: "user_profile_avatar",
        resourceId: params.userId,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { mime_type: params.mimeType, byte_size: params.byteSize },
      });

      await client.query("COMMIT");
      return mapAvatarRow(res.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteAvatar(params: {
    userId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ProfileAvatarDTO> {
    const pool = await this.getPool();
    const client = await pool.connect();
    try {
      await this.beginForUser(client, params.userId);
      const res = await client.query(
        `DELETE FROM public.user_profile_avatars WHERE user_id = $1`,
        [params.userId],
      );
      await this.insertAudit(client, {
        actorUserId: params.userId,
        action: "profile.avatar.deleted",
        resourceType: "user_profile_avatar",
        resourceId: params.userId,
        requestId: params.requestId,
        clientIp: params.clientIp,
        metadata: { removed: (res.rowCount ?? 0) > 0 },
      });
      await client.query("COMMIT");
      return mapAvatarRow(undefined);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
}

export class InMemoryProfileAvatarRepository implements ProfileAvatarRepository {
  private readonly profiles = new Map<string, { fullName: string; contactPhone: string }>();
  private readonly avatars = new Map<string, AvatarRow>();

  async getAvatar(userId: string): Promise<ProfileAvatarDTO> {
    return mapAvatarRow(this.avatars.get(userId));
  }

  async getAccountProfile(params: {
    userId: string;
    email: string;
    fallbackName?: string | null;
  }): Promise<AccountProfileDTO> {
    const stored = this.profiles.get(params.userId);
    const avatar = mapAvatarRow(this.avatars.get(params.userId));
    return {
      user_id: params.userId,
      email: params.email,
      full_name: stored?.fullName ?? params.fallbackName ?? params.email.split("@")[0] ?? "User",
      contact_phone: stored?.contactPhone ?? "",
      avatar_data_url: avatar.avatar_data_url,
      avatar_mime_type: avatar.mime_type,
      avatar_updated_at: avatar.updated_at,
    };
  }

  async updateAccountProfile(params: {
    userId: string;
    email: string;
    fullName?: string;
    contactPhone?: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<AccountProfileDTO> {
    const prev = this.profiles.get(params.userId) ?? {
      fullName: params.email.split("@")[0] ?? "User",
      contactPhone: "",
    };
    this.profiles.set(params.userId, {
      fullName: params.fullName ?? prev.fullName,
      contactPhone: params.contactPhone ?? prev.contactPhone,
    });
    return this.getAccountProfile({ userId: params.userId, email: params.email });
  }

  async upsertAvatar(params: {
    userId: string;
    mimeType: AllowedAvatarMime;
    imageBase64: string;
    byteSize: number;
    sha256Hex: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ProfileAvatarDTO> {
    const row: AvatarRow = {
      mime_type: params.mimeType,
      image_base64: params.imageBase64,
      updated_at: new Date().toISOString(),
    };
    this.avatars.set(params.userId, row);
    return mapAvatarRow(row);
  }

  async deleteAvatar(params: {
    userId: string;
    requestId: string;
    clientIp: string | null;
  }): Promise<ProfileAvatarDTO> {
    this.avatars.delete(params.userId);
    return mapAvatarRow(undefined);
  }
}
