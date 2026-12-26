/**
 * Idempotency-Key persistence (`public.api_idempotency_keys`) & conflict detection
 * so financial invoices, payments, dispensing, and booking writes never execute twice.
 */

import { createHash } from "node:crypto";
import type { Pool } from "pg";

import { getSharedPool } from "./repository.js";

export class IdempotencyConflictError extends Error {
  readonly statusCode = 409;
  readonly code = "IDEMPOTENCY_KEY_CONFLICT";
  readonly title = "Idempotency key reused with different payload";

  constructor(
    message = "The same Idempotency-Key cannot be reused for a different request payload.",
  ) {
    super(message);
    this.name = "IdempotencyConflictError";
  }
}

export interface StoredIdempotencyRecord {
  readonly requestHash: string;
  readonly statusCode: number;
  readonly responseBody: unknown;
}

export interface IdempotencyStore {
  get(
    actorUserId: string,
    idempotencyKey: string,
    routePath: string,
  ): Promise<StoredIdempotencyRecord | null>;
  save(input: {
    actorUserId: string;
    idempotencyKey: string;
    method: string;
    routePath: string;
    requestHash: string;
    statusCode: number;
    responseBody: unknown;
  }): Promise<void>;
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, StoredIdempotencyRecord & { expiresAtMs: number }>();

  private keyFor(actorUserId: string, idempotencyKey: string, routePath: string): string {
    return `${actorUserId}:${routePath}:${idempotencyKey}`;
  }

  async get(
    actorUserId: string,
    idempotencyKey: string,
    routePath: string,
  ): Promise<StoredIdempotencyRecord | null> {
    const rec = this.records.get(this.keyFor(actorUserId, idempotencyKey, routePath));
    if (!rec) return null;
    if (rec.expiresAtMs <= Date.now()) {
      this.records.delete(this.keyFor(actorUserId, idempotencyKey, routePath));
      return null;
    }
    return {
      requestHash: rec.requestHash,
      statusCode: rec.statusCode,
      responseBody: rec.responseBody,
    };
  }

  async save(input: {
    actorUserId: string;
    idempotencyKey: string;
    method: string;
    routePath: string;
    requestHash: string;
    statusCode: number;
    responseBody: unknown;
  }): Promise<void> {
    this.records.set(this.keyFor(input.actorUserId, input.idempotencyKey, input.routePath), {
      requestHash: input.requestHash,
      statusCode: input.statusCode,
      responseBody: input.responseBody,
      expiresAtMs: Date.now() + 24 * 60 * 60 * 1000,
    });
  }
}

export class PostgresIdempotencyStore implements IdempotencyStore {
  constructor(private readonly poolProvider: () => Promise<Pool> = getSharedPool) {}

  async get(
    actorUserId: string,
    idempotencyKey: string,
    routePath: string,
  ): Promise<StoredIdempotencyRecord | null> {
    const pool = await this.poolProvider();
    const res = await pool.query<{
      request_hash: string;
      status_code: number;
      response_body: unknown;
    }>(
      `
      SELECT request_hash, status_code, response_body
      FROM public.api_idempotency_keys
      WHERE actor_user_id = $1
        AND idempotency_key = $2
        AND route_path = $3
        AND expires_at > now()
      LIMIT 1
      `,
      [actorUserId, idempotencyKey, routePath],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      requestHash: row.request_hash,
      statusCode: Number(row.status_code),
      responseBody: row.response_body,
    };
  }

  async save(input: {
    actorUserId: string;
    idempotencyKey: string;
    method: string;
    routePath: string;
    requestHash: string;
    statusCode: number;
    responseBody: unknown;
  }): Promise<void> {
    const pool = await this.poolProvider();
    await pool.query(
      `
      INSERT INTO public.api_idempotency_keys (
        actor_user_id, idempotency_key, method, route_path,
        request_hash, status_code, response_body
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
      ON CONFLICT (actor_user_id, idempotency_key, route_path) DO NOTHING
      `,
      [
        input.actorUserId,
        input.idempotencyKey,
        input.method,
        input.routePath,
        input.requestHash,
        input.statusCode,
        JSON.stringify(input.responseBody),
      ],
    );
  }
}

export function computeRequestHash(method: string, routePath: string, body: unknown): string {
  const canonical = JSON.stringify({ method: method.toUpperCase(), routePath, body });
  return createHash("sha256").update(canonical).digest("hex");
}

export async function executeIdempotent<T>(params: {
  store?: IdempotencyStore;
  actorUserId: string;
  idempotencyKey?: string;
  method: string;
  routePath: string;
  body: unknown;
  execute: () => Promise<{ statusCode: number; body: T }>;
}): Promise<{ statusCode: number; body: T; replayed: boolean }> {
  const key = params.idempotencyKey?.trim();
  if (!key || !params.store) {
    const fresh = await params.execute();
    return { ...fresh, replayed: false };
  }

  const requestHash = computeRequestHash(params.method, params.routePath, params.body);
  const existing = await params.store.get(params.actorUserId, key, params.routePath);
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new IdempotencyConflictError();
    }
    return {
      statusCode: existing.statusCode,
      body: existing.responseBody as T,
      replayed: true,
    };
  }

  const fresh = await params.execute();
  if (fresh.statusCode >= 200 && fresh.statusCode < 300) {
    await params.store
      .save({
        actorUserId: params.actorUserId,
        idempotencyKey: key,
        method: params.method,
        routePath: params.routePath,
        requestHash,
        statusCode: fresh.statusCode,
        responseBody: fresh.body,
      })
      .catch(() => undefined);
  }
  return { ...fresh, replayed: false };
}
