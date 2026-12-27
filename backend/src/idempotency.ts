/**
 * Idempotency-Key persistence (`public.api_idempotency_keys`) & conflict detection
 * so financial invoices, payments, dispensing, and booking writes never execute twice.
 */

import { createHash } from "node:crypto";
import type { Pool } from "pg";

import { getSharedPool } from "./repository.js";

export class IdempotencyConflictError extends Error {
  readonly statusCode = 409;
  readonly code: string = "IDEMPOTENCY_KEY_CONFLICT";
  readonly title: string = "Idempotency key reused with different payload";

  constructor(
    message = "The same Idempotency-Key cannot be reused for a different request payload.",
  ) {
    super(message);
    this.name = "IdempotencyConflictError";
  }
}

class WriteInProgressError extends IdempotencyConflictError {
  override readonly code = "WRITE_IN_PROGRESS";
  override readonly title = "Write awaiting confirmation";
  constructor() {
    super("An earlier submission is still unconfirmed. Check its status before retrying.");
  }
}

interface Reservation {
  actorUserId: string;
  idempotencyKey: string;
  method: string;
  routePath: string;
  requestHash: string;
}

export interface StoredIdempotencyRecord {
  readonly requestHash: string;
  readonly statusCode: number;
  readonly responseBody: unknown;
}

export interface IdempotencyStore {
  reserve(input: Reservation): Promise<boolean>;
  release(input: Reservation): Promise<void>;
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

  async reserve(input: Reservation): Promise<boolean> {
    const key = this.keyFor(input.actorUserId, input.idempotencyKey, input.routePath);
    if ((this.records.get(key)?.expiresAtMs ?? 0) > Date.now()) return false;
    this.records.set(key, {
      requestHash: input.requestHash, statusCode: 0, responseBody: null,
      expiresAtMs: Date.now() + 24 * 60 * 60_000,
    });
    return true;
  }

  async release(input: Reservation): Promise<void> {
    const key = this.keyFor(input.actorUserId, input.idempotencyKey, input.routePath);
    if (this.records.get(key)?.statusCode === 0) this.records.delete(key);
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

  // The shared primary key arbitrates concurrent requests across server instances.
  // Status zero is internal only, and is never returned as an HTTP status.
  async reserve(input: Reservation): Promise<boolean> {
    const pool = await this.poolProvider();
    const result = await pool.query(
      `INSERT INTO public.api_idempotency_keys AS keys
        (actor_user_id, idempotency_key, method, route_path, request_hash, status_code, response_body)
       VALUES ($1, $2, $3, $4, $5, 0, 'null'::jsonb)
       ON CONFLICT (actor_user_id, idempotency_key, route_path) DO UPDATE
       SET method = EXCLUDED.method, request_hash = EXCLUDED.request_hash,
           status_code = 0, response_body = 'null'::jsonb, created_at = now(),
           expires_at = now() + interval '24 hours'
       WHERE keys.expires_at <= now()`,
      [input.actorUserId, input.idempotencyKey, input.method, input.routePath, input.requestHash],
    );
    return result.rowCount === 1;
  }

  async release(input: Reservation): Promise<void> {
    const pool = await this.poolProvider();
    await pool.query(
      `DELETE FROM public.api_idempotency_keys
       WHERE actor_user_id = $1 AND idempotency_key = $2 AND route_path = $3
         AND request_hash = $4 AND status_code = 0`,
      [input.actorUserId, input.idempotencyKey, input.routePath, input.requestHash],
    );
  }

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
      INSERT INTO public.api_idempotency_keys AS keys (
        actor_user_id, idempotency_key, method, route_path,
        request_hash, status_code, response_body
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
      ON CONFLICT (actor_user_id, idempotency_key, route_path) DO UPDATE
      SET status_code = EXCLUDED.status_code, response_body = EXCLUDED.response_body
      WHERE keys.status_code = 0 AND keys.request_hash = EXCLUDED.request_hash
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
  const reservation = {
    actorUserId: params.actorUserId, idempotencyKey: key, method: params.method,
    routePath: params.routePath, requestHash,
  };
  if (!(await params.store.reserve(reservation))) {
    const existing = await params.store.get(params.actorUserId, key, params.routePath);
    if (!existing) throw new WriteInProgressError();
    if (existing.requestHash !== requestHash) {
      throw new IdempotencyConflictError();
    }
    if (existing.statusCode === 0) throw new WriteInProgressError();
    return {
      statusCode: existing.statusCode,
      body: existing.responseBody as T,
      replayed: true,
    };
  }

  let fresh;
  try {
    fresh = await params.execute();
  } catch (error) {
    await params.store.release(reservation).catch(() => undefined);
    throw error;
  }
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
  } else {
    await params.store.release(reservation);
  }
  return { ...fresh, replayed: false };
}
