/**
 * Non-sequential Namma Arogya Patient ID generator & GF(2^5) Crockford Base32 checksum.
 *
 * Format: `NA-XXXX-XXXX-C`
 * - 8 CSPRNG characters (`crypto.randomInt`) from Crockford Base32 (excludes I, L, O, U)
 *   -> 40 bits of uniform entropy (~1.1 trillion combinations; non-sequential; zero PII/Aadhaar).
 * - 1 check character (`C`) via primitive polynomial x^5 + x^2 + 1 (`0x25`) over GF(2^5):
 *   detects 100% of single-character substitutions and 100% of adjacent transpositions.
 */

import { randomInt } from "node:crypto";

export const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CHAR_TO_VAL = new Map<string, number>(
  Array.from(CROCKFORD_ALPHABET).map((ch, idx) => [ch, idx]),
);
const AMBIGUOUS_MAP: Record<string, string> = { I: "1", L: "1", O: "0" };
const GF32_POLY = 0x25;

export const NAMMA_AROGYA_ID_REGEX =
  /^NA-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]$/;

export function computeCheckChar(payload8: string): string {
  if (payload8.length !== 8) {
    throw new Error("Patient ID payload must be exactly 8 Crockford Base32 characters.");
  }
  let acc = 0;
  for (const ch of payload8) {
    const val = CHAR_TO_VAL.get(ch);
    if (val === undefined) {
      throw new Error(`Character '${ch}' is not in Crockford Base32 alphabet.`);
    }
    let shifted = acc << 1;
    if (shifted & 0x20) {
      shifted ^= GF32_POLY;
    }
    acc = (shifted & 0x1f) ^ val;
  }
  return CROCKFORD_ALPHABET[acc]!;
}

export function generateNammaArogyaPatientId(): string {
  let payload = "";
  for (let i = 0; i < 8; i += 1) {
    payload += CROCKFORD_ALPHABET[randomInt(CROCKFORD_ALPHABET.length)]!;
  }
  const check = computeCheckChar(payload);
  return `NA-${payload.slice(0, 4)}-${payload.slice(4)}-${check}`;
}

export function normalizeNammaArogyaPatientId(raw: string): string | null {
  let compact = raw.trim().toUpperCase().replace(/[\s\-_]+/g, "");
  if (compact.startsWith("NA")) {
    compact = compact.slice(2);
  }
  if (compact.length !== 9) {
    return null;
  }
  const chars: string[] = [];
  for (const ch of compact) {
    const mapped = AMBIGUOUS_MAP[ch] ?? ch;
    if (!CHAR_TO_VAL.has(mapped)) {
      return null;
    }
    chars.push(mapped);
  }
  const body = chars.slice(0, 8).join("");
  const check = chars[8]!;
  return `NA-${body.slice(0, 4)}-${body.slice(4)}-${check}`;
}

export function isValidNammaArogyaPatientId(value: string): boolean {
  if (!NAMMA_AROGYA_ID_REGEX.test(value)) {
    return false;
  }
  const payload = `${value.slice(3, 7)}${value.slice(8, 12)}`;
  return value[13] === computeCheckChar(payload);
}
