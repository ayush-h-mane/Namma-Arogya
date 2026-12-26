/**
 * Private Amazon S3 Report Storage Gateway (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`).
 *
 * Connected via AWS Amplify Gen 3 first-party S3 integration (`BUCKET_NAME`, `BUCKET_REGION`)
 * with automatic least-privilege IAM session credentials (zero static AWS keys).
 *
 * Security invariants:
 * - Private bucket only (`BlockPublicAcls`, `IgnorePublicAcls`, `BlockPublicPolicy`, `RestrictPublicBuckets`).
 * - Short-lived presigned upload URLs (120 s) locked to declared `ContentType`.
 * - Short-lived presigned download URLs (60 s) forcing `Content-Disposition: attachment`.
 * - Server-side streaming byte inspection & SHA-256 verification before marking any report verified.
 */

import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { CircuitBreaker, type CircuitBreakerRegistry } from "./circuitBreaker.js";
import {
  MAX_REPORT_SIZE_BYTES,
  sanitizeReportFilename,
  type AllowedReportMime,
} from "./magicBytes.js";

export const UPLOAD_URL_TTL_SECONDS = 120;
export const DOWNLOAD_URL_TTL_SECONDS = 60;

export interface S3ObjectInspection {
  readonly exists: boolean;
  readonly sizeBytes: number;
  readonly headerBytes: Uint8Array;
  readonly sha256Hex: string;
}

export interface ReportStorageGateway {
  isConfigured(): boolean;
  createSignedUploadUrl(params: {
    key: string;
    contentType: AllowedReportMime;
    expiresInSeconds?: number;
  }): Promise<{ url: string; expiresInSeconds: number }>;
  inspectAndHashObject(params: {
    key: string;
    maxBytes?: number;
  }): Promise<S3ObjectInspection>;
  createSignedDownloadUrl(params: {
    key: string;
    filename: string;
    contentType: AllowedReportMime;
    expiresInSeconds?: number;
  }): Promise<{ url: string; expiresInSeconds: number }>;
  deleteObjectBestEffort(key: string): Promise<void>;
}

export class AwsS3ReportStorageGateway implements ReportStorageGateway {
  private readonly bucket: string;
  private readonly region: string;
  private readonly s3Breaker: CircuitBreaker;
  private client: S3Client | null = null;

  constructor(options?: {
    bucket?: string;
    region?: string;
    breakerRegistry?: CircuitBreakerRegistry;
  }) {
    this.bucket = (options?.bucket ?? process.env.BUCKET_NAME ?? "").trim();
    this.region = (
      options?.region ??
      process.env.BUCKET_REGION ??
      process.env.AWS_REGION ??
      "ap-south-1"
    ).trim();
    const breakerOpts = {
      name: "s3_storage",
      failureThreshold: 5,
      cooldownMs: 30_000,
      timeoutMs: 10_000,
    };
    this.s3Breaker = options?.breakerRegistry
      ? options.breakerRegistry.getOrCreate(breakerOpts)
      : new CircuitBreaker(breakerOpts);
  }

  isConfigured(): boolean {
    return Boolean(this.bucket && this.region);
  }

  private getClient(): S3Client {
    if (!this.bucket) {
      throw new Error("S3 reports vault is not configured (missing BUCKET_NAME).");
    }
    if (!this.client) {
      this.client = new S3Client({ region: this.region });
    }
    return this.client;
  }

  async createSignedUploadUrl(params: {
    key: string;
    contentType: AllowedReportMime;
    expiresInSeconds?: number;
  }): Promise<{ url: string; expiresInSeconds: number }> {
    const expiresInSeconds = params.expiresInSeconds ?? UPLOAD_URL_TTL_SECONDS;
    const cmd = new PutObjectCommand({
      Bucket: this.bucket,
      Key: params.key,
      ContentType: params.contentType,
    });
    const url = await this.s3Breaker.execute(() =>
      getSignedUrl(this.getClient(), cmd, { expiresIn: expiresInSeconds }),
    );
    return { url, expiresInSeconds };
  }

  async inspectAndHashObject(params: {
    key: string;
    maxBytes?: number;
  }): Promise<S3ObjectInspection> {
    const maxBytes = params.maxBytes ?? MAX_REPORT_SIZE_BYTES;
    try {
      const resp = await this.s3Breaker.execute(() =>
        this.getClient().send(
          new GetObjectCommand({
            Bucket: this.bucket,
            Key: params.key,
          }),
        ),
      );
      if (!resp.Body) {
        return { exists: false, sizeBytes: 0, headerBytes: new Uint8Array(), sha256Hex: "" };
      }

      const hash = createHash("sha256");
      const headerChunks: Buffer[] = [];
      let headerCollected = 0;
      let totalSize = 0;

      for await (const chunk of resp.Body as AsyncIterable<Uint8Array>) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalSize += buf.length;
        if (totalSize > maxBytes) {
          return {
            exists: true,
            sizeBytes: totalSize,
            headerBytes: Buffer.concat(headerChunks).subarray(0, 64),
            sha256Hex: "",
          };
        }
        hash.update(buf);
        if (headerCollected < 64) {
          const take = buf.subarray(0, 64 - headerCollected);
          headerChunks.push(take);
          headerCollected += take.length;
        }
      }

      return {
        exists: true,
        sizeBytes: totalSize,
        headerBytes: Buffer.concat(headerChunks),
        sha256Hex: hash.digest("hex"),
      };
    } catch (err) {
      const code = (err as { name?: string; $metadata?: { httpStatusCode?: number } })?.name;
      const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata
        ?.httpStatusCode;
      if (code === "NoSuchKey" || status === 404) {
        return { exists: false, sizeBytes: 0, headerBytes: new Uint8Array(), sha256Hex: "" };
      }
      throw err;
    }
  }

  async createSignedDownloadUrl(params: {
    key: string;
    filename: string;
    contentType: AllowedReportMime;
    expiresInSeconds?: number;
  }): Promise<{ url: string; expiresInSeconds: number }> {
    const expiresInSeconds = params.expiresInSeconds ?? DOWNLOAD_URL_TTL_SECONDS;
    const safeName = sanitizeReportFilename(params.filename).replace(/"/g, "");
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: params.key,
      ResponseContentDisposition: `attachment; filename="${safeName}"`,
      ResponseContentType: params.contentType,
    });
    const url = await this.s3Breaker.execute(() =>
      getSignedUrl(this.getClient(), cmd, { expiresIn: expiresInSeconds }),
    );
    return { url, expiresInSeconds };
  }

  async deleteObjectBestEffort(key: string): Promise<void> {
    try {
      await this.s3Breaker.execute(() =>
        this.getClient().send(
          new DeleteObjectCommand({
            Bucket: this.bucket,
            Key: key,
          }),
        ),
      );
    } catch {
      // Best-effort cleanup of untrusted rejected uploads
    }
  }
}
