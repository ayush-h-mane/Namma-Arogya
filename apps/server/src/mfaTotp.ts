/**
 * RFC 6238 TOTP MFA, AES-256-GCM Secret Encryption & scrypt Recovery Codes (Slice 6 / ADR-13).
 *
 * Security invariants:
 * - Zero external dependencies — pure Node.js `node:crypto`.
 * - 160-bit CSPRNG TOTP secrets encrypted at rest with AES-256-GCM before storing in PostgreSQL.
 * - Replay protection via monotonic `lastUsedStep` tracking (each 30s code accepted at most once).
 * - One-time recovery codes hashed with salted `scryptSync` and verified via `timingSafeEqual`.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;

export function encodeBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return out;
}

export function decodeBase32(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) {
      throw new Error("Invalid Base32 TOTP secret.");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecretBase32(): string {
  return encodeBase32(randomBytes(20)); // 160-bit RFC 4226/6238 secret
}

export function buildOtpAuthUri(params: {
  issuer?: string;
  accountEmail: string;
  secretBase32: string;
}): string {
  const issuer = params.issuer ?? "Namma Arogya";
  const label = encodeURIComponent(`${issuer}:${params.accountEmail}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(params.secretBase32)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

export function computeTotpForStep(secretBase32: string, step: number): string {
  const key = decodeBase32(secretBase32);
  const counter = Buffer.alloc(8);
  const big = BigInt(step);
  counter.writeBigUInt64BE(big, 0);

  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);

  const otp = binary % 10 ** TOTP_DIGITS;
  return String(otp).padStart(TOTP_DIGITS, "0");
}

export function verifyTotpCode(params: {
  secretBase32: string;
  code: string;
  nowMs?: number;
  windowSteps?: number;
  lastUsedStep?: number | null;
}): { valid: boolean; matchedStep: number | null } {
  const normalized = params.code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) {
    return { valid: false, matchedStep: null };
  }

  const nowMs = params.nowMs ?? Date.now();
  const currentStep = Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
  const windowSteps = params.windowSteps ?? 1;
  const candidateBuf = Buffer.from(normalized, "utf8");

  for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
    const step = currentStep + delta;
    if (step < 0) continue;
    if (params.lastUsedStep !== null && params.lastUsedStep !== undefined && step <= params.lastUsedStep) {
      continue; // Replay protection
    }
    const expected = computeTotpForStep(params.secretBase32, step);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (timingSafeEqual(candidateBuf, expectedBuf)) {
      return { valid: true, matchedStep: step };
    }
  }
  return { valid: false, matchedStep: null };
}

function deriveEncryptionKey(rawSecret: string): Buffer {
  return createHash("sha256").update(`namma-arogya:mfa:v1:${rawSecret}`).digest();
}

export function resolveMfaEncryptionMaterial(): string {
  const explicit = process.env.MFA_ENCRYPTION_KEY?.trim();
  if (explicit && explicit.length >= 16) {
    return explicit;
  }
  if (process.env.ENFORCE_DOCTOR_MFA === "true") {
    throw new Error(
      "MFA_ENCRYPTION_KEY (>= 16 chars) is required when ENFORCE_DOCTOR_MFA=true.",
    );
  }
  // Ephemeral deterministic fallback derived from Amplify backend key for non-production preview/tests
  const fallbackSeed =
    process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY?.trim() || "namma-arogya-local-test-mfa-key";
  return fallbackSeed;
}

export function encryptTotpSecret(secretBase32: string, keyMaterial?: string): string {
  const key = deriveEncryptionKey(keyMaterial ?? resolveMfaEncryptionMaterial());
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(secretBase32, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptTotpSecret(ciphertext: string, keyMaterial?: string): string {
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Unsupported MFA secret ciphertext format.");
  }
  const key = deriveEncryptionKey(keyMaterial ?? resolveMfaEncryptionMaterial());
  const iv = Buffer.from(parts[1]!, "hex");
  const tag = Buffer.from(parts[2]!, "hex");
  const payload = Buffer.from(parts[3]!, "hex");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(payload), decipher.final()]).toString("utf8");
}

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = randomBytes(8);
    let raw = "";
    for (let j = 0; j < 8; j += 1) {
      raw += RECOVERY_ALPHABET[bytes[j]! % RECOVERY_ALPHABET.length]!;
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function hashRecoveryCode(code: string): string {
  const normalized = normalizeRecoveryCode(code);
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(normalized, salt, 32).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyRecoveryCodeHash(code: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = parts[1]!;
  const expected = Buffer.from(parts[2]!, "hex");
  const actual = scryptSync(normalizeRecoveryCode(code), salt, 32);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
