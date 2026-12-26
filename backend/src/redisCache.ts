/**
 * Zero-dependency RESP2 Redis client + Stateless Cache layer (`REDIS_URL`).
 *
 * When `REDIS_URL` (`redis://` or `rediss://`) is configured, reads/writes and shared
 * rate-limit counters go through Redis protected by a CircuitBreaker. When `REDIS_URL`
 * is unset (e.g. local/BASIC preview) or Redis trips its breaker, operations transparently
 * degrade to a bounded in-memory LRU TTL store so no requests ever block.
 */

import net from "node:net";
import tls from "node:tls";

import { CircuitBreaker, type CircuitBreakerRegistry, type CircuitState } from "./circuitBreaker.js";

type RespValue = string | number | null | RespValue[];

function encodeRespCommand(args: readonly (string | number)[]): Buffer {
  const parts: string[] = [`*${args.length}\r\n`];
  for (const arg of args) {
    const str = String(arg);
    const bytes = Buffer.byteLength(str, "utf8");
    parts.push(`$${bytes}\r\n${str}\r\n`);
  }
  return Buffer.from(parts.join(""), "utf8");
}

function parseRespValue(buf: Buffer, offset = 0): { value: RespValue; nextOffset: number } | null {
  if (offset >= buf.length) return null;
  const lineEnd = buf.indexOf("\r\n", offset);
  if (lineEnd === -1) return null;

  const prefix = String.fromCharCode(buf[offset]!);
  const line = buf.subarray(offset + 1, lineEnd).toString("utf8");
  const afterLine = lineEnd + 2;

  if (prefix === "+" || prefix === "-") {
    if (prefix === "-") {
      throw new Error(`Redis error: ${line}`);
    }
    return { value: line, nextOffset: afterLine };
  }
  if (prefix === ":") {
    return { value: Number.parseInt(line, 10), nextOffset: afterLine };
  }
  if (prefix === "$") {
    const len = Number.parseInt(line, 10);
    if (len === -1) {
      return { value: null, nextOffset: afterLine };
    }
    const end = afterLine + len;
    if (buf.length < end + 2) return null;
    return {
      value: buf.subarray(afterLine, end).toString("utf8"),
      nextOffset: end + 2,
    };
  }
  if (prefix === "*") {
    const count = Number.parseInt(line, 10);
    if (count === -1) {
      return { value: null, nextOffset: afterLine };
    }
    const items: RespValue[] = [];
    let cursor = afterLine;
    for (let i = 0; i < count; i += 1) {
      const child = parseRespValue(buf, cursor);
      if (!child) return null;
      items.push(child.value);
      cursor = child.nextOffset;
    }
    return { value: items, nextOffset: cursor };
  }
  throw new Error(`Unexpected RESP prefix: ${prefix}`);
}

export class MinimalRedisClient {
  private readonly url: URL;

  constructor(redisUrl: string) {
    this.url = new URL(redisUrl);
  }

  async command(args: readonly (string | number)[], timeoutMs = 2000): Promise<RespValue> {
    const isTls = this.url.protocol === "rediss:";
    const host = this.url.hostname || "127.0.0.1";
    const port = Number(this.url.port || (isTls ? 6380 : 6379));
    const username = this.url.username ? decodeURIComponent(this.url.username) : "";
    const password = this.url.password ? decodeURIComponent(this.url.password) : "";
    const dbMatch = this.url.pathname.match(/^\/(\d+)/);
    const dbIndex = dbMatch?.[1] ? Number(dbMatch[1]) : 0;

    return new Promise<RespValue>((resolve, reject) => {
      const socket = isTls
        ? tls.connect({ host, port, servername: host, rejectUnauthorized: true })
        : net.connect({ host, port });

      const chunks: Buffer[] = [];
      let settled = false;
      let expectedReplies = 1;
      const payloads: Buffer[] = [];

      if (password) {
        expectedReplies += 1;
        payloads.push(
          encodeRespCommand(username ? ["AUTH", username, password] : ["AUTH", password]),
        );
      }
      if (dbIndex > 0) {
        expectedReplies += 1;
        payloads.push(encodeRespCommand(["SELECT", dbIndex]));
      }
      payloads.push(encodeRespCommand(args));

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(new Error(`Redis command timed out (${timeoutMs}ms)`));
      }, timeoutMs);

      const finish = (err: Error | null, val?: RespValue) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.end();
        if (err) reject(err);
        else resolve(val ?? null);
      };

      socket.on("connect", () => {
        socket.write(Buffer.concat(payloads));
      });
      socket.on("data", (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const combined = Buffer.concat(chunks);
        try {
          let offset = 0;
          let lastValue: RespValue = null;
          for (let i = 0; i < expectedReplies; i += 1) {
            const parsed = parseRespValue(combined, offset);
            if (!parsed) return; // wait for more bytes
            lastValue = parsed.value;
            offset = parsed.nextOffset;
          }
          finish(null, lastValue);
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      });
      socket.on("error", (err) => finish(err));
    });
  }
}

interface MemoryCacheEntry {
  json: string;
  expiresAtMs: number;
}

export interface CacheStatsSnapshot {
  readonly mode: "redis" | "memory_fallback";
  readonly hits: number;
  readonly misses: number;
  readonly sets: number;
  readonly invalidations: number;
  readonly hit_rate_pct: number;
  readonly memory_entries: number;
  readonly breaker_state: CircuitState;
}

export class StatelessCache {
  private readonly redis: MinimalRedisClient | null;
  private readonly breaker: CircuitBreaker;
  private readonly memory = new Map<string, MemoryCacheEntry>();
  private readonly memoryCounters = new Map<string, { count: number; expiresAtMs: number }>();
  private readonly maxMemoryEntries: number;
  private hits = 0;
  private misses = 0;
  private sets = 0;
  private invalidations = 0;

  constructor(options?: {
    redisUrl?: string;
    maxMemoryEntries?: number;
    registry?: CircuitBreakerRegistry;
  }) {
    const rawUrl = (options?.redisUrl ?? process.env.REDIS_URL ?? "").trim();
    this.redis = rawUrl ? new MinimalRedisClient(rawUrl) : null;
    this.maxMemoryEntries = options?.maxMemoryEntries ?? 2000;
    const breakerOptions = {
      name: "redis_cache",
      failureThreshold: 3,
      cooldownMs: 30_000,
      timeoutMs: 1_500,
    };
    this.breaker = options?.registry
      ? options.registry.getOrCreate(breakerOptions)
      : new CircuitBreaker(breakerOptions);
  }

  private pruneExpiredMemory(now: number): void {
    for (const [k, entry] of this.memory.entries()) {
      if (entry.expiresAtMs <= now) {
        this.memory.delete(k);
      }
    }
    while (this.memory.size >= this.maxMemoryEntries) {
      const oldestKey = this.memory.keys().next().value;
      if (!oldestKey) break;
      this.memory.delete(oldestKey);
    }
  }

  async ping(): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const res = await this.breaker.execute(() => this.redis!.command(["PING"]));
      return res === "PONG";
    } catch {
      return false;
    }
  }

  async getJson<T>(key: string): Promise<T | null> {
    if (this.redis) {
      try {
        const raw = await this.breaker.execute(() => this.redis!.command(["GET", key]));
        if (typeof raw === "string") {
          this.hits += 1;
          return JSON.parse(raw) as T;
        }
        this.misses += 1;
        return null;
      } catch {
        // Fallback smoothly to in-memory store
      }
    }

    const now = Date.now();
    const entry = this.memory.get(key);
    if (!entry || entry.expiresAtMs <= now) {
      if (entry) this.memory.delete(key);
      this.misses += 1;
      return null;
    }
    // Refresh LRU order
    this.memory.delete(key);
    this.memory.set(key, entry);
    this.hits += 1;
    return JSON.parse(entry.json) as T;
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    const serialized = JSON.stringify(value);
    const effectiveTtl = Math.max(1, Math.floor(ttlSeconds));
    this.sets += 1;

    if (this.redis) {
      try {
        await this.breaker.execute(() =>
          this.redis!.command(["SET", key, serialized, "EX", effectiveTtl]),
        );
        return;
      } catch {
        // Fallback to local memory
      }
    }

    const now = Date.now();
    if (this.memory.size >= this.maxMemoryEntries) {
      this.pruneExpiredMemory(now);
    }
    this.memory.set(key, {
      json: serialized,
      expiresAtMs: now + effectiveTtl * 1000,
    });
  }

  async delete(key: string): Promise<void> {
    this.invalidations += 1;
    this.memory.delete(key);
    if (this.redis) {
      try {
        await this.breaker.execute(() => this.redis!.command(["DEL", key]));
      } catch {
        // Best-effort delete
      }
    }
  }

  async invalidatePrefix(prefix: string): Promise<number> {
    let removed = 0;
    for (const k of [...this.memory.keys()]) {
      if (k.startsWith(prefix)) {
        this.memory.delete(k);
        removed += 1;
      }
    }
    if (this.redis) {
      try {
        let cursor = "0";
        do {
          const reply = (await this.breaker.execute(() =>
            this.redis!.command(["SCAN", cursor, "MATCH", `${prefix}*`, "COUNT", 100]),
          )) as RespValue[];
          const nextCursor = typeof reply?.[0] === "string" ? reply[0] : "0";
          const keys = Array.isArray(reply?.[1])
            ? reply[1].filter((k): k is string => typeof k === "string")
            : [];
          if (keys.length > 0) {
            await this.breaker.execute(() => this.redis!.command(["DEL", ...keys]));
            removed += keys.length;
          }
          cursor = nextCursor;
        } while (cursor !== "0");
      } catch {
        // Best-effort prefix invalidation
      }
    }
    this.invalidations += removed;
    return removed;
  }

  async incrementWindow(key: string, windowSeconds: number): Promise<number> {
    const ttl = Math.max(1, Math.floor(windowSeconds));
    if (this.redis) {
      try {
        const count = await this.breaker.execute(() => this.redis!.command(["INCR", key]));
        if (count === 1) {
          await this.breaker.execute(() => this.redis!.command(["EXPIRE", key, ttl]));
        }
        return typeof count === "number" ? count : 1;
      } catch {
        // Fall through to memory counter
      }
    }

    const now = Date.now();
    const existing = this.memoryCounters.get(key);
    if (!existing || existing.expiresAtMs <= now) {
      this.memoryCounters.set(key, { count: 1, expiresAtMs: now + ttl * 1000 });
      return 1;
    }
    existing.count += 1;
    return existing.count;
  }

  getStats(): CacheStatsSnapshot {
    const totalLookups = this.hits + this.misses;
    const hitRate =
      totalLookups > 0 ? Math.round((this.hits / totalLookups) * 10000) / 100 : 0;
    const mode: "redis" | "memory_fallback" =
      this.redis && this.breaker.getState() !== "open" ? "redis" : "memory_fallback";
    return {
      mode,
      hits: this.hits,
      misses: this.misses,
      sets: this.sets,
      invalidations: this.invalidations,
      hit_rate_pct: hitRate,
      memory_entries: this.memory.size,
      breaker_state: this.breaker.getState(),
    };
  }
}
