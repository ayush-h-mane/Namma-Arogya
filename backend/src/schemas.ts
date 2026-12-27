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
    blood_group: z
      .enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"])
      .nullable()
      .optional(),
    emergency_contact_name: z
      .string()
      .min(2)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Emergency contact name", 2, ctx))
      .nullable()
      .optional(),
    emergency_contact_phone: z
      .string()
      .min(10)
      .max(20)
      .transform((v, ctx) => normalizeContactNumber(v, ctx))
      .nullable()
      .optional(),
    known_allergies_summary: z
      .string()
      .max(500)
      .transform((v) => v.trim())
      .nullable()
      .optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.full_name !== undefined ||
      data.contact_number !== undefined ||
      data.permanent_address !== undefined ||
      data.preferred_locale !== undefined ||
      data.blood_group !== undefined ||
      data.emergency_contact_name !== undefined ||
      data.emergency_contact_phone !== undefined ||
      data.known_allergies_summary !== undefined,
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
    portal_role: z
      .enum([
        "patient",
        "doctor",
        "owner",
        "nurse",
        "pharmacist",
        "receptionist",
        "lab_technician",
        "manager",
        "platform_admin",
        "insurer",
      ])
      .optional(),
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

export const MfaEnrollSchema = z
  .object({
    friendly_name: z.string().trim().min(2).max(80).optional(),
  })
  .strict();

export const MfaChallengeSchema = z
  .object({
    factor_id: z.string().uuid("Provide a valid MFA factor UUID."),
  })
  .strict();

export const MfaVerifySchema = z
  .object({
    factor_id: z.string().uuid().optional(),
    challenge_id: z.string().max(128).optional(),
    code: z
      .string()
      .trim()
      .min(6, "Enter the 6-digit authenticator code or an 8-character recovery code.")
      .max(16),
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

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const CreateEncounterSchema = z
  .object({
    discipline: z.enum(["medical", "dental"]).default("medical"),
    encounter_date: z
      .string()
      .regex(ISO_DATE_RE, "encounter_date must be YYYY-MM-DD.")
      .optional(),
    chief_complaint: z
      .string()
      .min(3)
      .max(1000)
      .transform((v, ctx) => normalizeNonBlank(v, "Chief complaint", 3, ctx)),
    examination_analysis: z
      .string()
      .max(4000)
      .transform((v) => v.trim())
      .default(""),
    private_clinical_notes: z
      .string()
      .max(4000)
      .transform((v) => v.trim())
      .nullable()
      .optional(),
    finalize_immediately: z.boolean().default(false),
  })
  .strict();

export const UpdateDraftEncounterSchema = z
  .object({
    chief_complaint: z
      .string()
      .min(3)
      .max(1000)
      .transform((v, ctx) => normalizeNonBlank(v, "Chief complaint", 3, ctx))
      .optional(),
    examination_analysis: z
      .string()
      .max(4000)
      .transform((v) => v.trim())
      .optional(),
    private_clinical_notes: z
      .string()
      .max(4000)
      .transform((v) => v.trim())
      .nullable()
      .optional(),
  })
  .strict()
  .refine(
    (d) =>
      d.chief_complaint !== undefined ||
      d.examination_analysis !== undefined ||
      d.private_clinical_notes !== undefined,
    { message: "Provide at least one encounter field to update." },
  );

export const CreateHistoryEntrySchema = z
  .object({
    category: z.enum(["allergy", "medical_condition", "dental_history", "surgery"]),
    title: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Title", 2, ctx)),
    clinical_status: z.enum(["active", "resolved", "completed"]).default("active"),
    recorded_date: z
      .string()
      .regex(ISO_DATE_RE, "recorded_date must be YYYY-MM-DD.")
      .optional(),
    details: z
      .string()
      .max(2000)
      .transform((v) => v.trim())
      .default(""),
    encounter_id: z.string().uuid().optional(),
  })
  .strict();

export const PrescriptionItemInputSchema = z
  .object({
    medicine_name: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Medicine name", 2, ctx)),
    dosage: z
      .string()
      .min(1)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "Dosage", 1, ctx)),
    frequency: z
      .string()
      .min(1)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "Frequency", 1, ctx)),
    duration: z
      .string()
      .min(1)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "Duration", 1, ctx)),
    instructions: z
      .string()
      .max(500)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const CreatePrescriptionSchema = z
  .object({
    notes: z
      .string()
      .max(2000)
      .transform((v) => v.trim())
      .default(""),
    items: z.array(PrescriptionItemInputSchema).min(1, "Add at least one medicine.").max(25),
  })
  .strict();

export const CreateAddendumSchema = z
  .object({
    target_type: z.enum(["encounter", "prescription", "history_entry"]),
    target_id: z.string().uuid("Provide a valid target record UUID."),
    reason: z
      .string()
      .min(3)
      .max(200)
      .transform((v, ctx) => normalizeNonBlank(v, "Correction reason", 3, ctx)),
    correction_text: z
      .string()
      .min(3)
      .max(3000)
      .transform((v, ctx) => normalizeNonBlank(v, "Correction text", 3, ctx)),
  })
  .strict();

export const CreateAppointmentSchema = z
  .object({
    scheduled_start_at: z.string().datetime({ offset: true }),
    scheduled_end_at: z.string().datetime({ offset: true }),
    visit_type: z
      .enum(["consultation", "follow_up", "dental_procedure", "review"])
      .default("follow_up"),
    notes: z
      .string()
      .max(1000)
      .transform((v) => v.trim())
      .default(""),
    encounter_id: z.string().uuid().optional(),
  })
  .strict()
  .refine(
    (d) => new Date(d.scheduled_end_at).getTime() > new Date(d.scheduled_start_at).getTime(),
    { message: "scheduled_end_at must be after scheduled_start_at." },
  );

export const InitiateReportUploadSchema = z
  .object({
    title: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Report title", 2, ctx)),
    report_category: z
      .enum(["lab", "imaging", "dental_xray", "discharge_summary", "other"])
      .default("lab"),
    filename: z
      .string()
      .min(1)
      .max(180)
      .transform((v) => v.trim()),
    content_type: z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"]),
    size_bytes: z
      .number()
      .int()
      .min(1, "File cannot be empty.")
      .max(10 * 1024 * 1024, "Diagnostic reports cannot exceed 10 MB."),
  })
  .strict();

export const RetractReportSchema = z
  .object({
    reason: z
      .string()
      .min(5)
      .max(300)
      .transform((v, ctx) => normalizeNonBlank(v, "Retraction reason", 5, ctx)),
  })
  .strict();

export const BookPatientAppointmentSchema = z
  .object({
    clinic_id: z.string().uuid("Select a participating clinic."),
    doctor_user_id: z.string().min(2, "Select a verified doctor.").max(128),
    scheduled_start_at: z.string().datetime({ offset: true }),
    scheduled_end_at: z.string().datetime({ offset: true }),
    visit_type: z
      .enum(["consultation", "follow_up", "dental_procedure", "review"])
      .default("consultation"),
    notes: z
      .string()
      .max(500)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict()
  .refine(
    (d) => new Date(d.scheduled_end_at).getTime() > new Date(d.scheduled_start_at).getTime(),
    { message: "scheduled_end_at must be after scheduled_start_at." },
  );

export const CancelPatientAppointmentSchema = z
  .object({
    reason: z
      .string()
      .max(200)
      .transform((v) => v.trim())
      .optional(),
  })
  .strict();

export const UpdateDoctorAppointmentStatusSchema = z
  .object({
    status: z.enum(["completed", "cancelled"]),
    reason: z
      .string()
      .max(200)
      .transform((v) => v.trim())
      .optional(),
  })
  .strict();

const FACILITY_TYPE_ENUM = z.enum(["clinic", "hospital", "dental_clinic", "diagnostic_center"]);

export const OwnerRegisterSchema = z
  .object({
    owner_full_name: z
      .string()
      .min(2)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Owner full name", 2, ctx)),
    email: z
      .string()
      .trim()
      .email("Provide a valid email address.")
      .max(254)
      .transform((v) => v.toLowerCase()),
    contact_phone: z
      .string()
      .min(10)
      .max(20)
      .transform((v, ctx) => normalizeContactNumber(v, ctx)),
    password: StrongPasswordSchema,
    facility_name: z
      .string()
      .min(3)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Facility name", 3, ctx)),
    facility_type: FACILITY_TYPE_ENUM.default("clinic"),
    license_number: z
      .string()
      .min(4)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "Facility license number", 4, ctx)),
    city: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "City", 2, ctx)),
    state: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "State", 2, ctx))
      .default("Karnataka"),
    address_line: z
      .string()
      .min(5)
      .max(300)
      .transform((v, ctx) => normalizeNonBlank(v, "Facility address", 5, ctx)),
    facility_phone: z
      .string()
      .min(10)
      .max(20)
      .transform((v, ctx) => normalizeContactNumber(v, ctx)),
  })
  .strict();

export const CreateFacilitySchema = z
  .object({
    facility_name: z
      .string()
      .min(3)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Facility name", 3, ctx)),
    facility_type: FACILITY_TYPE_ENUM.default("clinic"),
    license_number: z
      .string()
      .min(4)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "Facility license number", 4, ctx)),
    city: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "City", 2, ctx)),
    state: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "State", 2, ctx))
      .default("Karnataka"),
    address_line: z
      .string()
      .min(5)
      .max(300)
      .transform((v, ctx) => normalizeNonBlank(v, "Facility address", 5, ctx)),
    facility_phone: z
      .string()
      .min(10)
      .max(20)
      .transform((v, ctx) => normalizeContactNumber(v, ctx)),
  })
  .strict();

export const OnboardDoctorSchema = z
  .object({
    full_name: z
      .string()
      .min(2)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Doctor full name", 2, ctx)),
    email: z
      .string()
      .trim()
      .email("Provide a valid doctor email address.")
      .max(254)
      .transform((v) => v.toLowerCase()),
    initial_password: StrongPasswordSchema,
    registration_number: z
      .string()
      .min(4)
      .max(64)
      .transform((v, ctx) => normalizeNonBlank(v, "Registration number", 4, ctx)),
    discipline: z.enum(["medical", "dental"]).default("medical"),
    specialty: z
      .string()
      .min(2)
      .max(100)
      .transform((v, ctx) => normalizeNonBlank(v, "Specialty", 2, ctx)),
  })
  .strict();

export const OnboardStaffSchema = z
  .object({
    full_name: z
      .string()
      .min(2)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Staff full name", 2, ctx)),
    email: z
      .string()
      .trim()
      .email("Provide a valid staff email address.")
      .max(254)
      .transform((v) => v.toLowerCase()),
    initial_password: StrongPasswordSchema,
    staff_role: z.enum(["nurse", "pharmacist", "clinic_admin", "receptionist", "lab_technician"]),
    license_number: z
      .string()
      .max(80)
      .transform((v) => v.trim())
      .optional(),
  })
  .strict();

export const UpdateOwnerMemberStatusSchema = z
  .object({
    status: z.enum(["active", "suspended", "revoked"]),
  })
  .strict();

export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export const ChemistRegisterSchema = z
  .object({
    full_name: z
      .string()
      .min(2)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Chemist full name", 2, ctx)),
    email: z
      .string()
      .trim()
      .email("Provide a valid email address.")
      .max(254)
      .transform((v) => v.toLowerCase()),
    contact_phone: z
      .string()
      .min(10)
      .max(20)
      .transform((v, ctx) => normalizeContactNumber(v, ctx)),
    password: StrongPasswordSchema,
    store_name: z
      .string()
      .min(3)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Pharmacy store name", 3, ctx)),
    store_address: z
      .string()
      .min(5)
      .max(300)
      .transform((v, ctx) => normalizeNonBlank(v, "Store address", 5, ctx)),
    city: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "City", 2, ctx))
      .default("Bengaluru"),
    state: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "State", 2, ctx))
      .default("Karnataka"),
    license_number: z
      .string()
      .min(4)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "Drug license number", 4, ctx)),
    gstin_number: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase().replace(/\s+/g, ""))
      .refine((v) => GSTIN_RE.test(v), {
        message: "Provide a valid 15-character Indian GSTIN (e.g. 29ABCDE1234F1Z5).",
      }),
  })
  .strict();

export const LabTechRegisterSchema = z
  .object({
    full_name: z
      .string()
      .min(2)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Technician full name", 2, ctx)),
    email: z
      .string()
      .trim()
      .email("Provide a valid email address.")
      .max(254)
      .transform((v) => v.toLowerCase()),
    contact_phone: z
      .string()
      .min(10)
      .max(20)
      .transform((v, ctx) => normalizeContactNumber(v, ctx)),
    password: StrongPasswordSchema,
    lab_name: z
      .string()
      .min(3)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Diagnostic lab name", 3, ctx)),
    license_number: z
      .string()
      .min(4)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "Lab license number", 4, ctx)),
    is_external_lab: z.boolean().default(true),
    lab_address: z
      .string()
      .max(300)
      .transform((v) => v.trim().replace(/\s+/g, " "))
      .default(""),
    city: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "City", 2, ctx))
      .default("Bengaluru"),
    state: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "State", 2, ctx))
      .default("Karnataka"),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.is_external_lab && data.lab_address.length < 5) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["lab_address"],
        message: "External lab address is required (at least 5 characters).",
      });
    }
  });

export const AssignNurseTaskSchema = z
  .object({
    title: z
      .string()
      .min(3)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Task title", 3, ctx)),
    task_type: z
      .enum(["vitals", "medication_admin", "dressing", "sample_collection", "observation", "follow_up"])
      .default("vitals"),
    priority: z.enum(["routine", "urgent"]).default("routine"),
    instructions: z
      .string()
      .max(1000)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const UpdateNurseTaskStatusSchema = z
  .object({
    status: z.enum(["in_progress", "completed", "cancelled"]),
    completion_notes: z
      .string()
      .max(1000)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const RecordNurseVitalsSchema = z
  .object({
    clinic_id: z.string().uuid("Select your assigned clinic."),
    namma_arogya_id: z.string().trim().min(5).max(32),
    task_id: z.string().uuid().nullable().optional(),
    bp_systolic: z.number().int().min(40).max(300).nullable().optional(),
    bp_diastolic: z.number().int().min(20).max(200).nullable().optional(),
    pulse_bpm: z.number().int().min(25).max(250).nullable().optional(),
    temperature_c: z.number().min(30).max(45).nullable().optional(),
    spo2_percent: z.number().int().min(50).max(100).nullable().optional(),
    weight_kg: z.number().min(0.5).max(400).nullable().optional(),
    observation_note: z
      .string()
      .max(1000)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict()
  .refine(
    (d) =>
      d.bp_systolic != null ||
      d.bp_diastolic != null ||
      d.pulse_bpm != null ||
      d.temperature_c != null ||
      d.spo2_percent != null ||
      d.weight_kg != null ||
      d.observation_note.length > 0,
    { message: "Record at least one vital measurement or care observation note." },
  );

export const PharmacyPatientLookupSchema = z
  .object({
    clinic_id: z.string().uuid("Select your assigned pharmacy or clinic."),
    namma_arogya_id: z
      .string()
      .trim()
      .min(5, "Enter a Namma Arogya Patient ID (e.g., NA-XXXX-XXXX-C).")
      .max(32, "Patient ID exceeds maximum length."),
  })
  .strict();

export const RecordPrescriptionDispenseSchema = z
  .object({
    clinic_id: z.string().uuid("Select your assigned pharmacy or clinic."),
    dispense_status: z.enum(["dispensed", "partially_dispensed"]).default("dispensed"),
    dispensed_items_summary: z
      .string()
      .max(1000)
      .transform((v) => v.trim())
      .default(""),
    batch_reference: z
      .string()
      .max(100)
      .transform((v) => v.trim())
      .default(""),
    pharmacist_notes: z
      .string()
      .max(1000)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const ReceptionPatientLookupSchema = z
  .object({
    clinic_id: z.string().uuid("Select your assigned clinic or hospital."),
    namma_arogya_id: z
      .string()
      .trim()
      .min(5, "Enter a Namma Arogya Patient ID (e.g., NA-XXXX-XXXX-C).")
      .max(32, "Patient ID exceeds maximum length."),
  })
  .strict();

export const ReceptionBookAppointmentSchema = z
  .object({
    clinic_id: z.string().uuid("Select your assigned clinic or hospital."),
    namma_arogya_id: z
      .string()
      .trim()
      .min(5, "Enter a Namma Arogya Patient ID (e.g., NA-XXXX-XXXX-C).")
      .max(32, "Patient ID exceeds maximum length."),
    doctor_user_id: z.string().min(2, "Select a verified doctor.").max(128),
    scheduled_start_at: z.string().datetime({ offset: true }),
    scheduled_end_at: z.string().datetime({ offset: true }),
    visit_type: z
      .enum(["consultation", "follow_up", "dental_procedure", "review"])
      .default("consultation"),
    notes: z
      .string()
      .max(500)
      .transform((v) => v.trim())
      .default(""),
    check_in_immediately: z.boolean().default(false),
  })
  .strict()
  .refine(
    (d) => new Date(d.scheduled_end_at).getTime() > new Date(d.scheduled_start_at).getTime(),
    { message: "scheduled_end_at must be after scheduled_start_at." },
  );

export const ReceptionUpdateAppointmentStatusSchema = z
  .object({
    status: z.enum(["cancelled", "no_show"]),
    reason: z
      .string()
      .max(200)
      .transform((v) => v.trim())
      .optional(),
  })
  .strict();

export const CreateLabOrderSchema = z
  .object({
    encounter_id: z.string().uuid("Select the active encounter for this test order."),
    test_name: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Test name", 2, ctx)),
    order_category: z
      .enum(["lab", "imaging", "dental_xray", "discharge_summary", "other"])
      .default("lab"),
    priority: z.enum(["routine", "urgent"]).default("routine"),
    specimen_or_instructions: z
      .string()
      .max(1000)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const UpdateLabOrderStatusSchema = z
  .object({
    status: z.enum(["sample_collected", "cancelled"]),
    technician_notes: z
      .string()
      .max(1000)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const InitiateLabReportUploadSchema = z
  .object({
    title: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Report title", 2, ctx)),
    filename: z
      .string()
      .min(1)
      .max(180)
      .transform((v) => v.trim()),
    content_type: z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"]),
    size_bytes: z
      .number()
      .int()
      .min(1, "File cannot be empty.")
      .max(10 * 1024 * 1024, "Diagnostic reports cannot exceed 10 MB."),
  })
  .strict();

export const ConfirmLabReportUploadSchema = z
  .object({
    technician_notes: z
      .string()
      .max(1000)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const BillLineItemInputSchema = z
  .object({
    description: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Line item description", 2, ctx)),
    category: z.enum(["consultation", "procedure", "lab", "pharmacy", "other"]).default("consultation"),
    quantity: z.number().int().min(1).max(1000).default(1),
    unit_price_paise: z.number().int().min(0).max(50_000_000),
    gst_rate_bps: z.number().int().min(0).max(2800).default(0),
  })
  .strict();

export const CreateClinicBillSchema = z
  .object({
    clinic_id: z.string().uuid("Select your assigned clinic or hospital."),
    namma_arogya_id: z
      .string()
      .trim()
      .min(5, "Enter a Namma Arogya Patient ID (e.g., NA-XXXX-XXXX-C).")
      .max(32, "Patient ID exceeds maximum length."),
    appointment_id: z.string().uuid().nullable().optional(),
    items: z.array(BillLineItemInputSchema).min(1, "Add at least one billing line item.").max(30),
    discount_paise: z.number().int().min(0).max(50_000_000).default(0),
    mark_paid_immediately: z.boolean().default(false),
    payment_method: z.enum(["cash", "upi", "card", "bank_transfer", "insurance"]).nullable().optional(),
    payment_reference: z
      .string()
      .max(80)
      .transform((v) => v.trim())
      .default(""),
    notes: z
      .string()
      .max(300)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict()
  .refine((d) => !d.mark_paid_immediately || Boolean(d.payment_method), {
    message: "Select a payment method when recording immediate payment.",
  });

export const RecordBillPaymentSchema = z
  .object({
    payment_method: z.enum(["cash", "upi", "card", "bank_transfer", "insurance"]),
    payment_reference: z
      .string()
      .max(80)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const VoidClinicBillSchema = z
  .object({
    reason: z
      .string()
      .min(5)
      .max(240)
      .transform((v, ctx) => normalizeNonBlank(v, "Void reason", 5, ctx)),
  })
  .strict();

// V3 Module A — Consent OTP, Emergency Override & Family Linking
export const CreateFamilyLinkSchema = z
  .object({
    dependent_namma_arogya_id: z.string().trim().min(6).max(32),
    relationship: z.enum(["child", "parent", "spouse", "guardian", "other"]),
    can_view_records: z.boolean().default(true),
    can_approve_emergency: z.boolean().default(true),
  })
  .strict();

export const RequestWriteConsentOtpSchema = z
  .object({
    purpose: z
      .string()
      .min(3)
      .max(48)
      .transform((v, ctx) => normalizeNonBlank(v, "Purpose", 3, ctx))
      .default("consultation_write"),
  })
  .strict();

export const VerifyWriteConsentOtpSchema = z
  .object({
    otp_code: z.string().trim().regex(/^\d{6}$/, "OTP must be a 6-digit numeric code."),
  })
  .strict();

export const CreateEmergencyOverrideSchema = z
  .object({
    clinical_urgency: z.enum(["unconscious", "life_threatening", "trauma", "other_emergency"]),
    override_reason: z
      .string()
      .min(10)
      .max(500)
      .transform((v, ctx) => normalizeNonBlank(v, "Emergency override reason", 10, ctx)),
  })
  .strict();

// V3 Module B — Manager Shifts, Beds, Admissions, Handovers & Escalations
export const UpsertStaffShiftSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    staff_user_id: z.string().trim().min(2).max(128),
    ward_or_department: z
      .string()
      .min(2)
      .max(100)
      .transform((v, ctx) => normalizeNonBlank(v, "Ward or department", 2, ctx)),
    shift_label: z.enum(["morning", "evening", "night", "general"]),
    shift_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Shift date must use YYYY-MM-DD."),
    status: z.enum(["scheduled", "on_duty", "completed", "on_leave", "cancelled"]).default("scheduled"),
    notes: z
      .string()
      .max(300)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const UpdateShiftStatusSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    status: z.enum(["scheduled", "on_duty", "completed", "on_leave", "cancelled"]),
  })
  .strict();

export const CreateClinicBedSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    ward_name: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "Ward name", 2, ctx)),
    bed_code: z
      .string()
      .min(1)
      .max(32)
      .transform((v, ctx) => normalizeNonBlank(v, "Bed code", 1, ctx)),
    bed_type: z
      .enum(["general", "semi_private", "private", "icu", "emergency", "maternity", "pediatric"])
      .default("general"),
    daily_rate_paise: z.number().int().min(0).max(5_000_000).default(0),
  })
  .strict();

export const UpdateBedStatusSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    status: z.enum(["available", "occupied", "maintenance", "reserved"]),
  })
  .strict();

export const CreatePatientAdmissionSchema = z
  .object({
    bed_id: z.string().uuid().nullable().default(null),
    ward_name: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "Ward name", 2, ctx)),
    admission_reason: z
      .string()
      .min(5)
      .max(400)
      .transform((v, ctx) => normalizeNonBlank(v, "Admission reason", 5, ctx)),
  })
  .strict();

export const DischargeAdmissionSchema = z
  .object({
    discharge_notes: z
      .string()
      .max(500)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const CreateNurseHandoverSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    ward_name: z
      .string()
      .min(2)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "Ward name", 2, ctx)),
    shift_label: z.enum(["morning", "evening", "night", "general"]),
    pending_task_count: z.number().int().min(0).max(500).default(0),
    handover_notes: z
      .string()
      .min(5)
      .max(1000)
      .transform((v, ctx) => normalizeNonBlank(v, "Handover notes", 5, ctx)),
  })
  .strict();

export const EscalateNurseTaskSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    severity: z.enum(["medium", "high", "critical"]).default("high"),
    reason: z
      .string()
      .min(5)
      .max(400)
      .transform((v, ctx) => normalizeNonBlank(v, "Escalation reason", 5, ctx)),
  })
  .strict();

// V3 Module C — Pharmacy Inventory & Substitutions
export const UpsertPharmacyInventorySchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    medicine_name: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Medicine name", 2, ctx)),
    generic_name: z
      .string()
      .max(160)
      .transform((v) => v.trim())
      .default(""),
    batch_number: z
      .string()
      .min(1)
      .max(64)
      .transform((v, ctx) => normalizeNonBlank(v, "Batch number", 1, ctx)),
    expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expiry date must use YYYY-MM-DD."),
    quantity_in_stock: z.number().int().min(0).max(1_000_000),
    reorder_level: z.number().int().min(0).max(100_000).default(10),
    unit_price_paise: z.number().int().min(0).max(10_000_000),
  })
  .strict();

export const AdjustPharmacyStockSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    quantity_delta: z.number().int().min(-100_000).max(100_000),
    reason: z
      .string()
      .min(3)
      .max(200)
      .transform((v, ctx) => normalizeNonBlank(v, "Reason", 3, ctx)),
  })
  .strict();

export const CreateSubstitutionRequestSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    original_medicine: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Original medicine", 2, ctx)),
    proposed_medicine: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Proposed medicine", 2, ctx)),
    reason: z
      .string()
      .min(5)
      .max(300)
      .transform((v, ctx) => normalizeNonBlank(v, "Reason", 5, ctx)),
  })
  .strict();

export const ReviewSubstitutionRequestSchema = z
  .object({
    decision: z.enum(["approved", "rejected"]),
    reviewer_notes: z
      .string()
      .max(300)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

// V3 Module D — Financials: Pharmacy Bills, Payroll & Expenses
export const PharmacyBillLineItemInputSchema = z
  .object({
    medicine_name: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Medicine name", 2, ctx)),
    batch_number: z
      .string()
      .max(64)
      .transform((v) => v.trim())
      .default(""),
    quantity: z.number().int().min(1).max(10_000),
    unit_price_paise: z.number().int().min(0).max(10_000_000),
    gst_rate_bps: z.number().int().min(0).max(2800).default(1200),
  })
  .strict();

export const CreatePharmacyBillSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    namma_arogya_id: z.string().trim().min(6).max(32),
    prescription_id: z.string().uuid().nullable().default(null),
    items: z.array(PharmacyBillLineItemInputSchema).min(1).max(30),
    mark_paid_immediately: z.boolean().default(false),
    payment_method: z.enum(["cash", "upi", "card", "bank_transfer", "insurance"]).nullable().default(null),
    payment_reference: z
      .string()
      .max(120)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict()
  .refine((d) => !d.mark_paid_immediately || Boolean(d.payment_method), {
    message: "Select a payment method when recording immediate payment.",
  });

export const VoidPharmacyBillSchema = VoidClinicBillSchema;

export const CreatePayrollRecordSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    staff_user_id: z.string().trim().min(2).max(128),
    pay_period: z.string().regex(/^\d{4}-\d{2}$/, "Pay period must use YYYY-MM."),
    base_salary_paise: z.number().int().min(0).max(100_000_000),
    allowances_paise: z.number().int().min(0).max(50_000_000).default(0),
    deductions_paise: z.number().int().min(0).max(50_000_000).default(0),
  })
  .strict();

export const MarkPayrollPaidSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    payment_reference: z
      .string()
      .min(3)
      .max(120)
      .transform((v, ctx) => normalizeNonBlank(v, "Payment reference", 3, ctx)),
  })
  .strict();

export const CreateClinicExpenseSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    category: z.enum(["supplies", "utilities", "equipment", "rent", "maintenance", "other"]),
    vendor_name: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Vendor name", 2, ctx)),
    description: z
      .string()
      .min(3)
      .max(400)
      .transform((v, ctx) => normalizeNonBlank(v, "Description", 3, ctx)),
    amount_paise: z.number().int().min(1).max(500_000_000),
    expense_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expense date must use YYYY-MM-DD."),
    receipt_reference: z
      .string()
      .max(120)
      .transform((v) => v.trim())
      .default(""),
  })
  .strict();

export const ReviewClinicExpenseSchema = z
  .object({
    clinic_id: z.string().uuid().optional(),
    decision: z.enum(["approved", "rejected"]),
  })
  .strict();

// V3 Module E — Platform Governance, Rx Templates & Referrals
export const ReviewPlatformVerificationSchema = z
  .object({
    entity_type: z.enum(["clinic", "doctor", "staff", "insurer"]),
    entity_id: z.string().trim().min(2).max(128),
    decision: z.enum(["verified", "suspended"]),
  })
  .strict();

export const RxTemplateItemSchema = z
  .object({
    medicine_name: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Medicine name", 2, ctx)),
    dosage: z.string().min(1).max(80).transform((v) => v.trim()),
    frequency: z.string().min(1).max(80).transform((v) => v.trim()),
    duration: z.string().min(1).max(80).transform((v) => v.trim()),
    instructions: z.string().max(240).transform((v) => v.trim()).default(""),
  })
  .strict();

export const CreateDoctorRxTemplateSchema = z
  .object({
    template_name: z
      .string()
      .min(2)
      .max(120)
      .transform((v, ctx) => normalizeNonBlank(v, "Template name", 2, ctx)),
    specialty: z.string().max(100).transform((v) => v.trim()).default(""),
    notes: z.string().max(300).transform((v) => v.trim()).default(""),
    items: z.array(RxTemplateItemSchema).min(1).max(20),
  })
  .strict();

export const CreatePatientReferralSchema = z
  .object({
    to_clinic_id: z.string().uuid().nullable().default(null),
    target_specialty: z
      .string()
      .min(2)
      .max(120)
      .transform((v, ctx) => normalizeNonBlank(v, "Target specialty", 2, ctx)),
    urgency: z.enum(["routine", "urgent", "emergency"]).default("routine"),
    reason: z
      .string()
      .min(5)
      .max(500)
      .transform((v, ctx) => normalizeNonBlank(v, "Referral reason", 5, ctx)),
  })
  .strict();

export const UpdateReferralStatusSchema = z
  .object({
    status: z.enum(["accepted", "completed", "cancelled"]),
  })
  .strict();

// V3 Module F — Health Insurance Loop (10th Portal)
export const InsurerRegisterSchema = z
  .object({
    company_name: z
      .string()
      .min(2)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Company name", 2, ctx)),
    underwriter_full_name: z
      .string()
      .min(2)
      .max(150)
      .transform((v, ctx) => normalizeNonBlank(v, "Underwriter name", 2, ctx)),
    email: z
      .string()
      .trim()
      .email("Provide a valid email address.")
      .max(254)
      .transform((v) => v.toLowerCase()),
    contact_phone: z
      .string()
      .min(10)
      .max(20)
      .transform((v, ctx) => normalizeContactNumber(v, ctx)),
    irdai_registration_number: z
      .string()
      .min(4)
      .max(80)
      .transform((v, ctx) => normalizeNonBlank(v, "IRDAI registration number", 4, ctx)),
    password: StrongPasswordSchema,
  })
  .strict();

export const CreateUnderwritingRequestSchema = z
  .object({
    insurer_user_id: z.string().trim().min(2).max(128),
    plan_id: z.string().uuid().nullable().default(null),
    patient_consent_accepted: z.literal(true, {
      errorMap: () => ({ message: "Explicit patient consent is required to share clearance status with an insurer." }),
    }),
  })
  .strict();

export const ResolvePatientConditionSchema = z
  .object({
    resolution_status: z.enum(["resolved", "healed", "in_remission"]),
    clinical_verification_notes: z
      .string()
      .min(5)
      .max(500)
      .transform((v, ctx) => normalizeNonBlank(v, "Clinical verification notes", 5, ctx)),
  })
  .strict();

export const IssueInsuranceClearanceSchema = z
  .object({
    clearance_status: z.enum([
      "cleared_no_active_conditions",
      "active_conditions_disclosed",
      "conditional_review_required",
    ]),
    clinical_remarks: z
      .string()
      .min(5)
      .max(500)
      .transform((v, ctx) => normalizeNonBlank(v, "Clinical remarks", 5, ctx)),
    valid_days: z.number().int().min(7).max(365).default(90),
  })
  .strict();

export const CreateInsurancePlanSchema = z
  .object({
    plan_code: z
      .string()
      .min(2)
      .max(48)
      .transform((v, ctx) => normalizeNonBlank(v, "Plan code", 2, ctx)),
    plan_name: z
      .string()
      .min(3)
      .max(160)
      .transform((v, ctx) => normalizeNonBlank(v, "Plan name", 3, ctx)),
    sum_insured_paise: z.number().int().min(100_000).max(10_000_000_000),
    base_annual_premium_paise: z.number().int().min(10_000).max(100_000_000),
    waiting_period_days: z.number().int().min(0).max(1460).default(30),
    requires_zero_active_conditions: z.boolean().default(true),
  })
  .strict();

export const RecordUnderwritingDecisionSchema = z
  .object({
    decision: z.enum([
      "eligible",
      "eligible_with_waiting_period",
      "deferred_active_condition",
      "declined",
    ]),
    underwriter_notes: z
      .string()
      .min(3)
      .max(500)
      .transform((v, ctx) => normalizeNonBlank(v, "Underwriter notes", 3, ctx)),
    quoted_annual_premium_paise: z.number().int().min(0).max(100_000_000).nullable().default(null),
  })
  .strict();

export const UnblockIpsSchema = z
  .object({
    ip_address: z
      .string()
      .min(3)
      .max(64)
      .transform((v, ctx) => normalizeNonBlank(v, "IP address", 3, ctx)),
  })
  .strict();

export const UploadProfileAvatarSchema = z
  .object({
    mime_type: z.enum(["image/jpeg", "image/png", "image/webp"]),
    image_base64: z
      .string()
      .trim()
      .min(16, "Avatar image payload is too small.")
      .max(248_000, "Avatar image payload exceeds 180 KB binary limit.")
      .regex(/^[A-Za-z0-9+/=]+$/, "Avatar payload must be valid base64."),
  })
  .strict();

export const UpdateAccountProfileSchema = z
  .object({
    full_name: z
      .string()
      .trim()
      .transform((v, ctx) => normalizeNonBlank(v, "Full name", 2, ctx))
      .optional(),
    contact_phone: z.string().trim().max(24).optional(),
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
  "secret_base32",
  "secret_ciphertext",
  "otpauth_uri",
  "recovery_codes",
  "totp_code",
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
