/**
 * Strict Zod v3 schemas & zero-PHI audit metadata sanitizer for Namma Arogya V1 Slice 1.
 *
 * Security invariants:
 * - `.strict()` rejects any unexpected keys (including `aadhaar`, `aadhaar_number`,
 *   `namma_arogya_id`, `clinical_notes`) with RFC 7807 HTTP 422 `VALIDATION_ERROR`.
 */

import { z } from "zod";

const CONTACT_ALLOWED_RE = /^\+?[0-9][0-9\s\-]{8,19}$/;

function normalizeNonBlank(value: string, fieldLabel: string, minLen: number, ctx: z.RefinementCtx): string {
  const cleaned = value.trim().replace(/\s+/g, " ");
  if (cleaned.length < minLen) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${fieldLabel} must be at least ${minLen} characters long.`,
    });
    return z.NEVER;
  }
  return cleaned;
}

function normalizeContactNumber(value: string, ctx: z.RefinementCtx): string {
  const raw = value.trim();
  if (!CONTACT_ALLOWED_RE.test(raw)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Contact number must contain 10 to 15 digits (optional leading '+', spaces, or hyphens).",
    });
    return z.NEVER;
  }
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Contact number must contain between 10 and 15 digits.",
    });
    return z.NEVER;
  }
  const normalized = raw.startsWith("+") ? `+${digits}` : digits;
  if (normalized.length > 20) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Contact number exceeds maximum length.",
    });
    return z.NEVER;
  }
  return normalized;
}

const StrongPasswordSchema = z
  .string()
  .min(12, "Password must be at least 12 characters long.")
  .max(128, "Password must be at most 128 characters long.")
  .refine((v) => v.trim() === v && v.trim().length > 0, {
    message: "Password must not start or end with whitespace.",
  });

export const PatientRegisterSchema = z
  .object({
    full_name: z
      .string()
      .min(2)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Full name", 2, ctx)),
    email: z
      .string()
      .trim()
      .email("Provide a valid email address.")
      .max(254)
      .transform((v) => v.toLowerCase()),
    contact_number: z
      .string()
      .min(10)
      .max(20)
      .transform((v, ctx) => normalizeContactNumber(v, ctx)),
    permanent_address: z
      .string()
      .min(5)
      .max(500)
      .transform((v, ctx) => normalizeNonBlank(v, "Permanent address", 5, ctx)),
    password: StrongPasswordSchema,
    preferred_locale: z.enum(["en", "kn"]).default("en"),
    dpdp_consent_accepted: z.literal(true, {
      errorMap: () => ({ message: "Explicit DPDP registration consent is required." }),
    }),
    consent_version: z.string().min(2).max(32).default("v1.0-synthetic"),
  })
  .strict();

export type PatientRegisterInput = z.infer<typeof PatientRegisterSchema>;

export const UpdatePatientProfileSchema = z
  .object({
    full_name: z
      .string()
      .min(2)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Full name", 2, ctx))
      .optional(),
    contact_number: z
      .string()
      .min(10)
      .max(20)
      .transform((v, ctx) => normalizeContactNumber(v, ctx))
      .optional(),
    permanent_address: z
      .string()
      .min(5)
      .max(500)
      .transform((v, ctx) => normalizeNonBlank(v, "Permanent address", 5, ctx))
      .optional(),
    preferred_locale: z.enum(["en", "kn"]).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.full_name !== undefined ||
      data.contact_number !== undefined ||
      data.permanent_address !== undefined ||
      data.preferred_locale !== undefined,
    { message: "Provide at least one profile field to update." },
  );

export type UpdatePatientProfileInput = z.infer<typeof UpdatePatientProfileSchema>;

export const LoginSchema = z
  .object({
    email: z
      .string()
      .trim()
      .email()
      .max(254)
      .transform((v) => v.toLowerCase()),
    password: z.string().min(1).max(128),
  })
  .strict();

export const ForgotPasswordSchema = z
  .object({
    email: z
      .string()
      .trim()
      .email()
      .max(254)
      .transform((v) => v.toLowerCase()),
  })
  .strict();

export const ResetPasswordSchema = z
  .object({
    token_hash: z.string().min(8).max(512),
    new_password: StrongPasswordSchema,
  })
  .strict();

export const StartDoctorClinicSessionSchema = z
  .object({
    clinic_id: z.string().uuid("Provide a valid clinic UUID.").optional(),
    clinic_slug: z
      .string()
      .min(2)
      .max(80)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Invalid clinic slug format.")
      .optional(),
  })
  .strict()
  .refine((data) => Boolean(data.clinic_id) !== Boolean(data.clinic_slug), {
    message: "Provide either clinic_id or clinic_slug.",
  });

export const DoctorPatientLookupSchema = z
  .object({
    namma_arogya_id: z
      .string()
      .trim()
      .min(5, "Enter a Namma Arogya Patient ID (e.g., NA-XXXX-XXXX-C).")
      .max(32, "Patient ID exceeds maximum length."),
  })
  .strict();

const FORBIDDEN_METADATA_KEYS = new Set([
  "full_name",
  "email",
  "phone",
  "primary_phone",
  "contact_number",
  "permanent_address",
  "address",
  "namma_arogya_id",
  "aadhaar",
  "aadhaar_number",
  "password",
  "access_token",
  "refresh_token",
  "token",
  "secret",
  "clinical_notes",
  "examination_findings",
  "examination_analysis",
  "diagnosis",
  "prescription",
  "patient_name",
  "requested_id",
  "raw_patient_id",
]);

export function sanitizeAuditMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!metadata) return {};
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (FORBIDDEN_METADATA_KEYS.has(key.toLowerCase())) {
      continue;
    }
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      clean[key] = value;
    } else if (
      Array.isArray(value) &&
      value.every((item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean")
    ) {
      clean[key] = [...value];
    }
  }
  return clean;
}
