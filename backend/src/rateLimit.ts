/**
 * Fixed-window per-instance rate limiter complementing AWS WAF & Amplify Auth built-in limits.
 *
 * Preserves active unexpired enforcement counters (never silently evicts live counters).
 * If the bucket cap is reached during an IP spray, unknown new keys fail closed (503) for
 * auth endpoints while existing tracked buckets stay enforced.
 */

import type { StatelessCache } from "./redisCache.js";

export interface WindowRule {
  readonly limit: number;
  readonly windowSeconds: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly statusCode: 200 | 429 | 503;
  readonly limit: number;
  readonly remaining: number;
  readonly resetEpoch: number;
  readonly retryAfter: number;
}

export const AUTH_REGISTER_RULES: readonly WindowRule[] = [
  { limit: 3, windowSeconds: 60 },
  { limit: 10, windowSeconds: 3600 },
];

export const AUTH_LOGIN_RULES: readonly WindowRule[] = [{ limit: 20, windowSeconds: 60 }];

export const AUTH_FORGOT_RULES: readonly WindowRule[] = [
  { limit: 2, windowSeconds: 60 },
  { limit: 3, windowSeconds: 900 },
];

export const DOCTOR_PATIENT_LOOKUP_RULES: readonly WindowRule[] = [
  { limit: 10, windowSeconds: 60 },
  { limit: 30, windowSeconds: 3600 },
];

export const AUTH_MFA_RULES: readonly WindowRule[] = [
  { limit: 5, windowSeconds: 60 },
  { limit: 15, windowSeconds: 900 },
];

interface BucketEntry {
  count: number;
  expiresAtSec: number;
}

export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly maxActiveBuckets: number;
  private readonly nowSec: () => number;

  constructor(options: { maxActiveBuckets?: number; nowSec?: () => number } = {}) {
    this.maxActiveBuckets = options.maxActiveBuckets ?? 50_000;
    this.nowSec = options.nowSec ?? (() => Math.floor(Date.now() / 1000));
  }

  private pruneExpired(now: number): void {
    for (const [k, entry] of this.buckets.entries()) {
      if (entry.expiresAtSec <= now) {
        this.buckets.delete(k);
      }
    }
  }

  checkAndIncrement(keyPrefix: string, rules: readonly WindowRule[]): RateLimitDecision {
    const now = this.nowSec();
    if (this.buckets.size >= this.maxActiveBuckets) {
      this.pruneExpired(now);
    }

    const windowKeys = rules.map((rule) => {
      const windowStart = Math.floor(now / rule.windowSeconds) * rule.windowSeconds;
      const resetEpoch = windowStart + rule.windowSeconds;
      return {
        rule,
        resetEpoch,
        key: `${keyPrefix}:${rule.windowSeconds}:${windowStart}`,
      };
    });

    // Fail closed if capacity is exhausted and a brand-new key would need insertion
    const needsNewKey = windowKeys.some((w) => !this.buckets.has(w.key));
    if (needsNewKey && this.buckets.size >= this.maxActiveBuckets) {
      return {
        allowed: false,
        statusCode: 503,
        limit: rules[0]?.limit ?? 1,
        remaining: 0,
        resetEpoch: now + 30,
        retryAfter: 30,
      };
    }

    // Check limits before incrementing so rejected calls still report accurate Retry-After
    let blocked: RateLimitDecision | null = null;
    for (const w of windowKeys) {
      const existing = this.buckets.get(w.key);
      const currentCount = existing && existing.expiresAtSec > now ? existing.count : 0;
      if (currentCount >= w.rule.limit) {
        const retryAfter = Math.max(1, w.resetEpoch - now);
        if (!blocked || retryAfter > blocked.retryAfter) {
          blocked = {
            allowed: false,
            statusCode: 429,
            limit: w.rule.limit,
            remaining: 0,
            resetEpoch: w.resetEpoch,
            retryAfter,
          };
        }
      }
    }
    if (blocked) {
      return blocked;
    }

    let tightestRemaining = Number.POSITIVE_INFINITY;
    let tightestLimit = rules[0]?.limit ?? 1;
    let tightestReset = now + (rules[0]?.windowSeconds ?? 60);

    for (const w of windowKeys) {
      const existing = this.buckets.get(w.key);
      const nextCount = existing && existing.expiresAtSec > now ? existing.count + 1 : 1;
      this.buckets.set(w.key, { count: nextCount, expiresAtSec: w.resetEpoch });
      const remaining = Math.max(0, w.rule.limit - nextCount);
      if (remaining < tightestRemaining) {
        tightestRemaining = remaining;
        tightestLimit = w.rule.limit;
        tightestReset = w.resetEpoch;
      }
    }

    return {
      allowed: true,
      statusCode: 200,
      limit: tightestLimit,
      remaining: tightestRemaining,
      resetEpoch: tightestReset,
      retryAfter: 0,
    };
  }

  /**
   * Horizontally shared rate-limit check backed by Redis (`StatelessCache`) when
   * `REDIS_URL` is configured, transparently falling back to local memory if unset/degraded.
   */
  async checkAndIncrementAsync(
    keyPrefix: string,
    rules: readonly WindowRule[],
    cache?: StatelessCache,
  ): Promise<RateLimitDecision> {
    if (!cache) {
      return this.checkAndIncrement(keyPrefix, rules);
    }

    const now = this.nowSec();
    let tightestRemaining = Number.POSITIVE_INFINITY;
    let tightestLimit = rules[0]?.limit ?? 1;
    let tightestReset = now + (rules[0]?.windowSeconds ?? 60);
    let maxRetryAfter = 0;
    let blockedLimit = 0;
    let blockedReset = now;

    for (const rule of rules) {
      const windowStart = Math.floor(now / rule.windowSeconds) * rule.windowSeconds;
      const resetEpoch = windowStart + rule.windowSeconds;
      const key = `rl:${keyPrefix}:${rule.windowSeconds}:${windowStart}`;
      const nextCount = await cache.incrementWindow(key, rule.windowSeconds);
      if (nextCount > rule.limit) {
        const retryAfter = Math.max(1, resetEpoch - now);
        if (retryAfter >= maxRetryAfter) {
          maxRetryAfter = retryAfter;
          blockedLimit = rule.limit;
          blockedReset = resetEpoch;
        }
      } else {
        const remaining = Math.max(0, rule.limit - nextCount);
        if (remaining < tightestRemaining) {
          tightestRemaining = remaining;
          tightestLimit = rule.limit;
          tightestReset = resetEpoch;
        }
      }
    }

    if (maxRetryAfter > 0) {
      return {
        allowed: false,
        statusCode: 429,
        limit: blockedLimit,
        remaining: 0,
        resetEpoch: blockedReset,
        retryAfter: maxRetryAfter,
      };
    }

    return {
      allowed: true,
      statusCode: 200,
      limit: tightestLimit,
      remaining: Number.isFinite(tightestRemaining) ? tightestRemaining : 0,
      resetEpoch: tightestReset,
      retryAfter: 0,
    };
  }
}
