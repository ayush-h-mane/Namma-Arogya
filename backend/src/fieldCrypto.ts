/**
 * Namma Arogya — Application-Layer AES-256-GCM Field Encryption Engine.
 *
 * Security invariants:
 * - Zero external dependencies (pure `node:crypto`).
 * - Derives a domain-separated 256-bit key per field purpose via HKDF-SHA256.
 * - Authenticated encryption (`aes-256-gcm`) with 96-bit CSPRNG IV and 128-bit auth tag.
 * - Envelope format: `enc:v1:<iv_base64>:<authTag_base64>:<ciphertext_base64>`.
 * - Backward compatible on reads for unencrypted legacy rows (strings without `enc:v1:` prefix).
 * - Fails closed when `REQUIRE_FIELD_ENCRYPTION=true` and key material is missing/weak.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const ENVELOPE_PREFIX = "enc:v1:";
const HKDF_SALT = Buffer.from("namma-arogya:field-crypto:v1", "utf8");

export class FieldEncryptionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "FieldEncryptionError";
  }
}

function getConfiguredMasterSecret(): string | null {
  const raw = (process.env.DATA_ENCRYPTION_KEY ?? process.env.MFA_ENCRYPTION_KEY ?? "").trim();
  return raw.length > 0 ? raw : null;
}

export function isFieldEncryptionConfigured(): boolean {
  const secret = getConfiguredMasterSecret();
  return secret !== null && secret.length >= 16;
}

function resolveFieldKey(purpose: string): Buffer | null {
  const secret = getConfiguredMasterSecret();
  const strict = process.env.REQUIRE_FIELD_ENCRYPTION === "true";

  if (!secret || secret.length < 16) {
    if (strict) {
      throw new FieldEncryptionError(
        "FIELD_ENCRYPTION_KEY_MISSING",
        "DATA_ENCRYPTION_KEY or MFA_ENCRYPTION_KEY (>= 16 chars) is required when REQUIRE_FIELD_ENCRYPTION=true.",
      );
    }
    return null;
  }

  return Buffer.from(
    hkdfSync("sha256", Buffer.from(secret, "utf8"), HKDF_SALT, Buffer.from(purpose, "utf8"), 32),
  );
}

export function isEncryptedField(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith(ENVELOPE_PREFIX);
}

export function encryptSensitiveField(
  plaintext: string | null | undefined,
  purpose: string,
): string | null {
  if (plaintext === null || plaintext === undefined) return null;
  if (plaintext.length === 0) return "";
  if (isEncryptedField(plaintext)) return plaintext;

  const key = resolveFieldKey(purpose);
  if (!key) {
    // Non-strict local dev/test mode without key configured: preserve synthetic value cleanly.
    return plaintext;
  }

  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(purpose, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptSensitiveField(
  stored: string | null | undefined,
  purpose: string,
): string | null {
  if (stored === null || stored === undefined) return null;
  if (!isEncryptedField(stored)) {
    return stored;
  }

  const secret = getConfiguredMasterSecret();
  if (!secret || secret.length < 16) {
    throw new FieldEncryptionError(
      "FIELD_DECRYPTION_KEY_MISSING",
      "Encryption key is required to decrypt protected clinical/patient fields.",
    );
  }

  const payload = stored.slice(ENVELOPE_PREFIX.length);
  const parts = payload.split(":");
  if (parts.length !== 3) {
    throw new FieldEncryptionError(
      "FIELD_CIPHERTEXT_CORRUPT",
      "Malformed encrypted field envelope.",
    );
  }

  const [ivB64, tagB64, dataB64] = parts as [string, string, string];
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(dataB64, "base64");
  const key = Buffer.from(
    hkdfSync("sha256", Buffer.from(secret, "utf8"), HKDF_SALT, Buffer.from(purpose, "utf8"), 32),
  );

  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(purpose, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new FieldEncryptionError(
      "FIELD_DECRYPTION_FAILED",
      "Encrypted field authentication tag verification failed.",
    );
  }
}
