/**
 * Lightweight asynchronous background job queue with retry/backoff,
 * dead-letter accounting, and optional PostgreSQL durability (`public.background_jobs`).
 */

import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

import { logError, logWarn } from "./logger.js";

export type BackgroundJobStatus = "queued" | "processing" | "completed" | "failed";

export interface QueuedJob {
  readonly id: string;
  readonly jobType: string;
  readonly payload: Record<string, unknown>;
  attempts: number;
  readonly maxAttempts: number;
  status: BackgroundJobStatus;
  runAfterMs: number;
  lastError: string | null;
}

export type JobHandler = (payload: Record<string, unknown>) => Promise<void>;

export interface JobQueueStatsSnapshot {
  readonly queued: number;
  readonly processing: number;
  readonly completed: number;
  readonly failed: number;
  readonly persisted_to_db: boolean;
}

export class BackgroundJobQueue {
  private readonly handlers = new Map<string, JobHandler>();
  private readonly queue: QueuedJob[] = [];
  private readonly poolProvider: (() => Promise<Pool>) | null;
  private readonly baseBackoffMs: number;
  private completedCount = 0;
  private failedCount = 0;
  private processingCount = 0;
  private drainPromise: Promise<void> | null = null;

  constructor(options?: { pool?: Pool | null; poolProvider?: (() => Promise<Pool>) | null; baseBackoffMs?: number }) {
    this.poolProvider = options?.poolProvider ?? (options?.pool ? async () => options.pool! : null);
    this.baseBackoffMs = options?.baseBackoffMs ?? 250;
  }

  registerHandler(jobType: string, handler: JobHandler): void {
    this.handlers.set(jobType, handler);
  }

  async enqueue(
    jobType: string,
    payload: Record<string, unknown>,
    options?: { maxAttempts?: number },
  ): Promise<string> {
    const id = randomUUID();
    const maxAttempts = Math.max(1, options?.maxAttempts ?? 3);

    if (this.poolProvider) {
      const pool = await this.poolProvider().catch(() => null);
      if (pool) {
        await pool
          .query(
            `
            INSERT INTO public.background_jobs (id, job_type, payload_json, status, max_attempts)
            VALUES ($1::uuid, $2, $3::jsonb, 'queued', $4)
            `,
            [id, jobType, JSON.stringify(payload), maxAttempts],
          )
          .catch(() => undefined);
      }
    }

    this.queue.push({
      id,
      jobType,
      payload,
      attempts: 0,
      maxAttempts,
      status: "queued",
      runAfterMs: Date.now(),
      lastError: null,
    });

    this.scheduleDrain();
    return id;
  }

  private scheduleDrain(): void {
    if (this.drainPromise) return;
    this.drainPromise = Promise.resolve()
      .then(() => this.runLoop())
      .finally(() => {
        this.drainPromise = null;
      });
  }

  private async runLoop(): Promise<void> {
    while (true) {
      const now = Date.now();
      const idx = this.queue.findIndex(
        (j) => j.status === "queued" && j.runAfterMs <= now,
      );
      if (idx === -1) {
        const nextPending = this.queue.find((j) => j.status === "queued");
        if (!nextPending) break;
        const delayMs = Math.max(5, Math.min(2000, nextPending.runAfterMs - now));
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      const job = this.queue[idx]!;
      this.queue.splice(idx, 1);
      await this.processSingle(job);
    }
  }

  private async processSingle(job: QueuedJob): Promise<void> {
    const handler = this.handlers.get(job.jobType);
    if (!handler) {
      job.status = "failed";
      job.lastError = `No handler registered for job_type=${job.jobType}`;
      this.failedCount += 1;
      await this.updateDbStatus(job);
      return;
    }

    job.status = "processing";
    job.attempts += 1;
    this.processingCount += 1;
    try {
      await handler(job.payload);
      job.status = "completed";
      this.completedCount += 1;
      await this.updateDbStatus(job);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      job.lastError = msg.slice(0, 500);
      if (job.attempts < job.maxAttempts) {
        job.status = "queued";
        job.runAfterMs = Date.now() + this.baseBackoffMs * Math.pow(2, job.attempts - 1);
        this.queue.push(job);
        logWarn("background_job_retry_scheduled", {
          job_id: job.id,
          job_type: job.jobType,
          attempts: job.attempts,
          max_attempts: job.maxAttempts,
        });
      } else {
        job.status = "failed";
        this.failedCount += 1;
        logError("background_job_dead_letter", {
          job_id: job.id,
          job_type: job.jobType,
          attempts: job.attempts,
          error: job.lastError,
        });
      }
      await this.updateDbStatus(job);
    } finally {
      this.processingCount = Math.max(0, this.processingCount - 1);
    }
  }

  private async updateDbStatus(job: QueuedJob): Promise<void> {
    if (!this.poolProvider) return;
    const pool = await this.poolProvider().catch(() => null);
    if (!pool) return;
    await pool
      .query(
        `
        UPDATE public.background_jobs
        SET status = $2::text,
            attempts = $3,
            last_error = $4,
            completed_at = CASE WHEN $2::text = 'completed' THEN now() ELSE completed_at END,
            updated_at = now()
        WHERE id = $1::uuid
        `,
        [job.id, job.status, job.attempts, job.lastError],
      )
      .catch(() => undefined);
  }

  async drainForTests(): Promise<void> {
    if (this.queue.some((j) => j.status === "queued")) {
      this.scheduleDrain();
    }
    if (this.drainPromise) {
      await this.drainPromise;
    }
  }

  getStats(): JobQueueStatsSnapshot {
    return {
      queued: this.queue.filter((j) => j.status === "queued").length,
      processing: this.processingCount,
      completed: this.completedCount,
      failed: this.failedCount,
      persisted_to_db: Boolean(this.poolProvider),
    };
  }
}
