import { describe, expect, it } from "vitest";

import {
  buildOtpAuthUri,
  computeTotpForStep,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecretBase32,
  hashRecoveryCode,
  resolveMfaEncryptionMaterial,
  verifyRecoveryCodeHash,
  verifyTotpCode,
} from "./mfaTotp.js";

describe("Slice 6 (Track A) — RFC 6238 TOTP MFA, AES-256-GCM & scrypt recovery codes", () => {
  it("generates Base32 secrets, otpauth URI, verifies TOTP within clock window, and rejects replay", () => {
    const secret = generateTotpSecretBase32();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);

    const uri = buildOtpAuthUri({
      accountEmail: "dr.vikram@nammaarogya.example.com",
      secretBase32: secret,
    });
    expect(uri).toContain("otpauth://totp/Namma%20Arogya");
    expect(uri).toContain(`secret=${secret}`);

    const fixedNowMs = 1_760_000_000_000;
    const step = Math.floor(fixedNowMs / 1000 / 30);
    const code = computeTotpForStep(secret, step);
    expect(code).toMatch(/^\d{6}$/);

    const firstCheck = verifyTotpCode({ secretBase32: secret, code, nowMs: fixedNowMs });
    expect(firstCheck.valid).toBe(true);
    expect(firstCheck.matchedStep).toBe(step);

    // Replay of the exact same time step must be rejected!
    const replayCheck = verifyTotpCode({
      secretBase32: secret,
      code,
      nowMs: fixedNowMs,
      lastUsedStep: firstCheck.matchedStep,
    });
    expect(replayCheck.valid).toBe(false);

    // Wrong 6-digit code must be rejected
    const badCode = code === "000000" ? "111111" : "000000";
    expect(verifyTotpCode({ secretBase32: secret, code: badCode, nowMs: fixedNowMs }).valid).toBe(
      false,
    );
  });

  it("encrypts and authenticates TOTP secrets with AES-256-GCM and rejects tampered ciphertexts", () => {
    const secret = generateTotpSecretBase32();
    const key = "test-strong-mfa-master-key-32bytes!";
    const ciphertext = encryptTotpSecret(secret, key);
    expect(ciphertext.startsWith("v1:")).toBe(true);
    expect(ciphertext).not.toContain(secret);
    expect(decryptTotpSecret(ciphertext, key)).toBe(secret);

    // Tampered tag/ciphertext fails GCM authentication
    const tampered = `${ciphertext.slice(0, -2)}ff`;
    expect(() => decryptTotpSecret(tampered, key)).toThrow();
  });

  it("generates and verifies salted scrypt recovery codes case-insensitively", () => {
    const codes = generateRecoveryCodes(8);
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);

    const hashed = hashRecoveryCode(codes[0]!);
    expect(hashed.startsWith("scrypt:")).toBe(true);
    expect(verifyRecoveryCodeHash(codes[0]!, hashed)).toBe(true);
    expect(verifyRecoveryCodeHash(codes[0]!.toLowerCase().replace("-", ""), hashed)).toBe(true);
    expect(verifyRecoveryCodeHash("XXXX-YYYY", hashed)).toBe(false);
  });

  it("fails closed if ENFORCE_DOCTOR_MFA=true without MFA_ENCRYPTION_KEY", () => {
    const prevEnforce = process.env.ENFORCE_DOCTOR_MFA;
    const prevKey = process.env.MFA_ENCRYPTION_KEY;
    try {
      process.env.ENFORCE_DOCTOR_MFA = "true";
      delete process.env.MFA_ENCRYPTION_KEY;
      expect(() => resolveMfaEncryptionMaterial()).toThrow(/MFA_ENCRYPTION_KEY/);
    } finally {
      if (prevEnforce === undefined) delete process.env.ENFORCE_DOCTOR_MFA;
      else process.env.ENFORCE_DOCTOR_MFA = prevEnforce;
      if (prevKey === undefined) delete process.env.MFA_ENCRYPTION_KEY;
      else process.env.MFA_ENCRYPTION_KEY = prevKey;
    }
  });
});
