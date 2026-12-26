/**
 * Idempotent Synthetic Demo Seeder for Namma Arogya V1 (Slices 1–5).
 *
 * Seeds strictly synthetic non-PHI demo personas, 2 participating clinics, 2 verified doctors,
 * cross-provider medical & dental encounters, prescriptions, allergies, surgeries, append-only
 * clinical addenda, follow-up appointments, audited access logs, and real valid PDF diagnostic
 * reports uploaded through the full 2-phase private S3 + magic-byte verification flow!
 *
 * Security:
 * - Refuses `production` unless `--allow-production` is explicitly passed.
 * - Passwords are supplied via environment variables (`DEMO_PATIENT_PASSWORD`, `DEMO_DOCTOR_PASSWORD`),
 *   never hardcoded in source control.
 */

import { createServerAdmin } from "@aws-amplifygen3/auth-js/server";
import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

const args = new Set(process.argv.slice(2));
const appUrl = (process.env.DEMO_APP_URL ?? "").replace(/\/+$/, "");
const backendUrl = (process.env.AMPLIFY_BACKEND_URL ?? "").replace(/\/+$/, "");
const branchArn = process.env.AMPLIFY_BACKEND_BRANCH_ARN ?? "";
const patientPassword = process.env.DEMO_PATIENT_PASSWORD ?? "";
const doctorPassword = process.env.DEMO_DOCTOR_PASSWORD ?? "";

if (
  !appUrl ||
  !backendUrl ||
  !branchArn ||
  !process.env.AMPLIFY_DATABASE_HOST ||
  !process.env.AMPLIFY_DATABASE_PORT ||
  !process.env.AMPLIFY_DATABASE_NAME
) {
  console.error("Missing Amplify backend/app environment variables.");
  process.exit(1);
}
if (branchArn.includes("/environment/production/") && !args.has("--allow-production")) {
  console.error("Refusing to seed demo data into production without --allow-production.");
  process.exit(1);
}
if (patientPassword.length < 12 || doctorPassword.length < 12) {
  console.error("DEMO_PATIENT_PASSWORD and DEMO_DOCTOR_PASSWORD (>= 12 chars) are required.");
  process.exit(1);
}

const DEMO_PATIENT_EMAIL = "ananya.demo@nammaarogya.example.com";
const DEMO_DOC_MEDICAL_EMAIL = "dr.vikram.demo@nammaarogya.example.com";
const DEMO_DOC_DENTAL_EMAIL = "dr.meera.demo@nammaarogya.example.com";

function escapePdfText(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** Builds a valid, human-readable PDF 1.4 document with embedded Helvetica text lines. */
function buildSyntheticPdf(title, lines) {
  const textOps = [
    "BT",
    "/F1 16 Tf",
    "50 760 Td",
    `(${escapePdfText(title)}) Tj`,
    "/F1 10 Tf",
    "0 -22 Td",
    "(NAMMA AROGYA SYNTHETIC DEMO REPORT - NOT REAL PATIENT DATA) Tj",
    "0 -18 Td",
    ...lines.flatMap((line) => [`(${escapePdfText(line)}) Tj`, "0 -15 Td"]),
    "ET",
  ].join("\n");

  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(textOps, "latin1")} >>\nstream\n${textOps}\nendstream\nendobj\n`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

function extractCookiePair(resp) {
  const sc = resp.headers.get("set-cookie") || "";
  const match = sc.match(/(__Host-amplifygen3\.session_token=[^;\s]+)/);
  if (!match?.[1]) {
    throw new Error(`Missing __Host-amplifygen3.session_token in Set-Cookie (${resp.status})`);
  }
  return match[1];
}

async function apiJson(path, options = {}) {
  const resp = await fetch(`${appUrl}${path}`, options);
  const text = await resp.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: resp.status, headers: resp.headers, json, resp };
}

const admin = createServerAdmin({ baseUrl: `${backendUrl}/auth` });

async function ensureAuthUser(email, password, name) {
  const listed = await admin.listUsers({ search: { field: "email", value: email } });
  const existing = listed.data?.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
  if (existing) {
    await admin.setUserPassword({ userId: existing.id, newPassword: password });
    return existing.id;
  }
  const created = await admin.createUser({ email, password, name });
  if (created.error || !created.data?.user?.id) {
    throw new Error(`Failed creating auth user ${email}: ${JSON.stringify(created.error)}`);
  }
  return created.data.user.id;
}

// 1. Provision auth users for the 2 demo doctors
const docMedicalId = await ensureAuthUser(
  DEMO_DOC_MEDICAL_EMAIL,
  doctorPassword,
  "Dr. Vikram Rao (Demo)",
);
const docDentalId = await ensureAuthUser(
  DEMO_DOC_DENTAL_EMAIL,
  doctorPassword,
  "Dr. Meera Nair (Demo)",
);

// 2. Provision 2 participating demo clinics, verified doctor profiles & multi-clinic memberships
const connector = createDatabaseConnector({ branchArn });
const pool = new pg.Pool(await connector.pgConfig());
let clinicA;
let clinicB;
try {
  await pool.query("BEGIN");
  const c1 = await pool.query(`
    INSERT INTO public.clinics (slug, clinic_code, name, city, state, status)
    VALUES ('indiranagar-general', 'NA-IND-01', 'Indiranagar General Clinic (Demo)', 'Bengaluru', 'Karnataka', 'active')
    ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, status = 'active'
    RETURNING id, slug, name
  `);
  const c2 = await pool.query(`
    INSERT INTO public.clinics (slug, clinic_code, name, city, state, status)
    VALUES ('jayanagar-dental', 'NA-JAY-02', 'Jayanagar Dental & Health Studio (Demo)', 'Bengaluru', 'Karnataka', 'active')
    ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, status = 'active'
    RETURNING id, slug, name
  `);
  clinicA = c1.rows[0];
  clinicB = c2.rows[0];

  await pool.query(
    `
    INSERT INTO public.doctor_profiles (
      user_id, full_name, registration_number, discipline, specialty, verification_status, verified_at
    ) VALUES (
      $1, 'Dr. Vikram Rao (Demo)', 'KMC-DEMO-2026-101', 'medical', 'General Medicine', 'verified', now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      full_name = EXCLUDED.full_name, verification_status = 'verified', verified_at = now(), updated_at = now()
    `,
    [docMedicalId],
  );
  await pool.query(
    `
    INSERT INTO public.doctor_profiles (
      user_id, full_name, registration_number, discipline, specialty, verification_status, verified_at
    ) VALUES (
      $1, 'Dr. Meera Nair (Demo)', 'KDC-DEMO-2026-202', 'dental', 'Endodontics & Preventive Dentistry', 'verified', now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      full_name = EXCLUDED.full_name, verification_status = 'verified', verified_at = now(), updated_at = now()
    `,
    [docDentalId],
  );

  // Dr. Vikram affiliated with BOTH clinics (demonstrates single-active-clinic DOC-01)
  for (const clinic of [clinicA, clinicB]) {
    await pool.query(
      `
      INSERT INTO public.clinic_memberships (clinic_id, user_id, role_code, status)
      VALUES ($1, $2, 'doctor', 'active')
      ON CONFLICT (clinic_id, user_id) DO UPDATE SET role_code = 'doctor', status = 'active', revoked_at = NULL
      `,
      [clinic.id, docMedicalId],
    );
  }
  // Dr. Meera affiliated with Jayanagar Dental Studio
  await pool.query(
    `
    INSERT INTO public.clinic_memberships (clinic_id, user_id, role_code, status)
    VALUES ($1, $2, 'doctor', 'active')
    ON CONFLICT (clinic_id, user_id) DO UPDATE SET role_code = 'doctor', status = 'active', revoked_at = NULL
    `,
    [clinicB.id, docDentalId],
  );
  await pool.query("COMMIT");
} catch (err) {
  await pool.query("ROLLBACK").catch(() => undefined);
  throw err;
} finally {
  await pool.end();
}

// 3. Register or sign in the synthetic demo patient
let patCookie = "";
let patient;
const regRes = await apiJson("/api/v1/auth/patient/register", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    full_name: "Ananya Sharma (Demo)",
    email: DEMO_PATIENT_EMAIL,
    contact_number: "+91 98450 11223",
    permanent_address: "42, 12th Main, HAL 2nd Stage, Indiranagar, Bengaluru 560038",
    password: patientPassword,
    preferred_locale: "en",
    dpdp_consent_accepted: true,
  }),
});
if (regRes.status === 201) {
  patCookie = extractCookiePair(regRes.resp);
  patient = regRes.json.patient;
} else if (regRes.status === 409) {
  await ensureAuthUser(DEMO_PATIENT_EMAIL, patientPassword, "Ananya Sharma (Demo)");
  const loginRes = await apiJson("/api/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: DEMO_PATIENT_EMAIL, password: patientPassword }),
  });
  if (loginRes.status !== 200) throw new Error(`Demo patient login failed (${loginRes.status})`);
  patCookie = extractCookiePair(loginRes.resp);
  const profRes = await apiJson("/api/v1/portal/profile", { headers: { cookie: patCookie } });
  patient = profRes.json;
} else {
  throw new Error(`Demo patient registration failed (${regRes.status}): ${JSON.stringify(regRes.json)}`);
}

// Check if demo records are already populated (idempotent!)
const existingRecords = await apiJson("/api/v1/portal/records", { headers: { cookie: patCookie } });
if ((existingRecords.json.encounters?.length ?? 0) >= 2 && (existingRecords.json.reports?.length ?? 0) >= 3) {
  console.log(
    JSON.stringify(
      {
        ok: true,
        already_seeded: true,
        app_url: appUrl,
        patient_email: DEMO_PATIENT_EMAIL,
        patient_id: patient.patient_id,
        namma_arogya_id: patient.namma_arogya_id,
        doctor_medical_email: DEMO_DOC_MEDICAL_EMAIL,
        doctor_dental_email: DEMO_DOC_DENTAL_EMAIL,
        counts: {
          encounters: existingRecords.json.encounters.length,
          prescriptions: existingRecords.json.prescriptions.length,
          reports: existingRecords.json.reports.length,
          history_entries: existingRecords.json.history_entries.length,
          surgeries: existingRecords.json.surgeries.length,
          appointments: existingRecords.json.appointments.length,
        },
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

async function uploadVerifiedPdf(clinicSlug, docCookie, encounterId, meta, pdfBytes) {
  const init = await apiJson(`/api/v1/clinics/${clinicSlug}/doctor/encounters/${encounterId}/reports/upload-url`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: docCookie },
    body: JSON.stringify({
      title: meta.title,
      report_category: meta.category,
      filename: meta.filename,
      content_type: "application/pdf",
      size_bytes: pdfBytes.length,
    }),
  });
  if (init.status !== 201) {
    throw new Error(`Report init failed (${init.status}): ${JSON.stringify(init.json)}`);
  }
  const putResp = await fetch(init.json.upload_url, {
    method: "PUT",
    headers: { "Content-Type": "application/pdf" },
    body: pdfBytes,
  });
  if (!putResp.ok) {
    throw new Error(`S3 PUT failed (${putResp.status})`);
  }
  const confirm = await apiJson(`/api/v1/clinics/${clinicSlug}/doctor/reports/${init.json.report.id}/confirm`, {
    method: "POST",
    headers: { cookie: docCookie },
  });
  if (confirm.status !== 200) {
    throw new Error(`Report confirm failed (${confirm.status}): ${JSON.stringify(confirm.json)}`);
  }
  return confirm.json;
}

// 4. Dr. Vikram Rao (Clinic A — Indiranagar General Clinic) authors medical history, surgery, encounter, Rx, addendum, 2 S3 PDFs & appointment
const docMedLogin = await apiJson("/api/v1/auth/login", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: DEMO_DOC_MEDICAL_EMAIL, password: doctorPassword }),
});
const docMedCookie = extractCookiePair(docMedLogin.resp);
await apiJson("/api/v1/auth/doctor/clinic-session/end", { method: "POST", headers: { cookie: docMedCookie } });
const startA = await apiJson("/api/v1/auth/doctor/clinic-session/start", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docMedCookie },
  body: JSON.stringify({ clinic_slug: "indiranagar-general" }),
});
if (startA.status !== 200) throw new Error(`Start Clinic A failed: ${JSON.stringify(startA.json)}`);

const lookupA = await apiJson("/api/v1/clinics/indiranagar-general/doctor/patients/lookup", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docMedCookie },
  body: JSON.stringify({ namma_arogya_id: patient.namma_arogya_id }),
});
if (lookupA.status !== 200) throw new Error(`Lookup A failed: ${JSON.stringify(lookupA.json)}`);

// History & Surgeries (Clinic A)
for (const entry of [
  {
    category: "allergy",
    title: "Penicillin / Amoxicillin",
    clinical_status: "active",
    recorded_date: "2021-04-12",
    details: "Mild urticarial rash observed in 2021; avoid beta-lactam penicillins.",
  },
  {
    category: "allergy",
    title: "House Dust Mites (Seasonal)",
    clinical_status: "active",
    recorded_date: "2024-11-08",
    details: "Triggers mild morning allergic rhinitis during winter months.",
  },
  {
    category: "medical_condition",
    title: "Subclinical Hypothyroidism",
    clinical_status: "active",
    recorded_date: "2024-02-19",
    details: "Well-controlled on low-dose Levothyroxine 25 mcg; TSH reviewed every 6 months.",
  },
  {
    category: "surgery",
    title: "Laparoscopic Appendectomy",
    clinical_status: "completed",
    recorded_date: "2023-06-15",
    details: "Uncomplicated laparoscopic procedure at Bengaluru hospital; full recovery.",
  },
]) {
  await apiJson(`/api/v1/clinics/indiranagar-general/doctor/patients/${patient.patient_id}/history-entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: docMedCookie },
    body: JSON.stringify(entry),
  });
}

// Encounter 1 (Medical — draft -> Rx -> finalize -> append-only addendum -> 2 verified PDFs)
const enc1Res = await apiJson(`/api/v1/clinics/indiranagar-general/doctor/patients/${patient.patient_id}/encounters`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docMedCookie },
  body: JSON.stringify({
    discipline: "medical",
    encounter_date: "2026-12-18",
    chief_complaint: "Annual Preventive Health Checkup & Seasonal Allergic Rhinitis",
    examination_analysis:
      "BP 118/76 mmHg, Pulse 74 bpm, SpO2 99%. Lungs clear bilaterally; mild nasal turbinate congestion consistent with seasonal allergic rhinitis. CBC & Thyroid profile reviewed — Hemoglobin 13.1 g/dL, TSH 3.4 mIU/L (well controlled).",
    private_clinical_notes:
      "Doctor-only private note: re-check TSH in 6 months; monitor for nocturnal wheeze if winter allergies worsen.",
    finalize_immediately: false,
  }),
});
const enc1 = enc1Res.json;

await apiJson(`/api/v1/clinics/indiranagar-general/doctor/encounters/${enc1.id}/prescriptions`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docMedCookie },
  body: JSON.stringify({
    notes: "Continue thyroid tablet on empty stomach; use saline nasal spray as needed.",
    items: [
      {
        medicine_name: "Levothyroxine Sodium 25 mcg",
        dosage: "1 tablet",
        frequency: "Once daily (1-0-0)",
        duration: "90 days",
        instructions: "Empty stomach, 30 mins before breakfast",
      },
      {
        medicine_name: "Montelukast 10mg + Levocetirizine 5mg",
        dosage: "1 tablet",
        frequency: "Once nightly (0-0-1)",
        duration: "10 days",
        instructions: "After dinner",
      },
      {
        medicine_name: "Cholecalciferol (Vitamin D3) 60,000 IU",
        dosage: "1 capsule",
        frequency: "Once weekly (Sunday)",
        duration: "8 weeks",
        instructions: "After lunch with warm milk",
      },
    ],
  }),
});

await apiJson(`/api/v1/clinics/indiranagar-general/doctor/encounters/${enc1.id}/finalize`, {
  method: "POST",
  headers: { cookie: docMedCookie },
});

await apiJson("/api/v1/clinics/indiranagar-general/doctor/addenda", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docMedCookie },
  body: JSON.stringify({
    target_type: "encounter",
    target_id: enc1.id,
    reason: "Clarified preventive follow-up labs",
    correction_text: "Added fasting lipid profile to next 6-month preventive review; existing prescription unchanged.",
  }),
});

await uploadVerifiedPdf(
  "indiranagar-general",
  docMedCookie,
  enc1.id,
  {
    title: "Complete Blood Count (CBC) & Hemoglobin Panel",
    category: "lab",
    filename: "cbc-panel-ananya-demo.pdf",
  },
  buildSyntheticPdf("Complete Blood Count (CBC) - Synthetic Demo", [
    `Patient: Ananya Sharma (Demo) | Patient ID: ${patient.namma_arogya_id}`,
    "Clinic: Indiranagar General Clinic (Demo), Bengaluru | Ordered by: Dr. Vikram Rao (Demo)",
    "Report Date: 2026-12-18",
    "------------------------------------------------------------------",
    "Hemoglobin (Hb):            13.1 g/dL      (Ref: 12.0 - 15.5 g/dL)  [NORMAL]",
    "Total WBC Count:            6,800 /uL      (Ref: 4,000 - 11,000)    [NORMAL]",
    "Platelet Count:             245,000 /uL    (Ref: 150,000 - 450,000) [NORMAL]",
    "RBC Count:                  4.52 M/uL      (Ref: 3.80 - 5.10)       [NORMAL]",
    "ESR (Westergren):           11 mm/hr       (Ref: 0 - 20 mm/hr)      [NORMAL]",
    "------------------------------------------------------------------",
    "Interpretation: Normal hematology panel. No anemia or active infection.",
  ]),
);

await uploadVerifiedPdf(
  "indiranagar-general",
  docMedCookie,
  enc1.id,
  {
    title: "Thyroid Function Profile (TSH, Free T3, Free T4)",
    category: "lab",
    filename: "thyroid-profile-ananya-demo.pdf",
  },
  buildSyntheticPdf("Thyroid Function Profile - Synthetic Demo", [
    `Patient: Ananya Sharma (Demo) | Patient ID: ${patient.namma_arogya_id}`,
    "Clinic: Indiranagar General Clinic (Demo), Bengaluru | Ordered by: Dr. Vikram Rao (Demo)",
    "Report Date: 2026-12-18",
    "------------------------------------------------------------------",
    "TSH (Ultrasensitive):       3.40 mIU/L     (Ref: 0.40 - 4.20 mIU/L) [CONTROLLED]",
    "Free T3:                    3.10 pg/mL     (Ref: 2.30 - 4.20 pg/mL) [NORMAL]",
    "Free T4:                    1.22 ng/dL     (Ref: 0.80 - 1.80 ng/dL) [NORMAL]",
    "------------------------------------------------------------------",
    "Interpretation: Euthyroid on Levothyroxine 25 mcg daily. Repeat in 6 months.",
  ]),
);

await apiJson(`/api/v1/clinics/indiranagar-general/doctor/patients/${patient.patient_id}/appointments`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docMedCookie },
  body: JSON.stringify({
    scheduled_start_at: "2027-01-15T05:00:00Z",
    scheduled_end_at: "2027-01-15T05:30:00Z",
    visit_type: "follow_up",
    notes: "Preventive checkup & fasting lipid / thyroid lab review (10:30 AM IST).",
    encounter_id: enc1.id,
  }),
});

// Keep Clinic A shift ended cleanly so doctor can freely choose either clinic during live demo
await apiJson("/api/v1/auth/doctor/clinic-session/end", { method: "POST", headers: { cookie: docMedCookie } });

// 5. Dr. Meera Nair (Clinic B — Jayanagar Dental & Health Studio) authors cross-provider dental history, encounter, Rx, X-ray PDF & appointment
const docDenLogin = await apiJson("/api/v1/auth/login", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: DEMO_DOC_DENTAL_EMAIL, password: doctorPassword }),
});
const docDenCookie = extractCookiePair(docDenLogin.resp);
await apiJson("/api/v1/auth/doctor/clinic-session/end", { method: "POST", headers: { cookie: docDenCookie } });
await apiJson("/api/v1/auth/doctor/clinic-session/start", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docDenCookie },
  body: JSON.stringify({ clinic_slug: "jayanagar-dental" }),
});
await apiJson("/api/v1/clinics/jayanagar-dental/doctor/patients/lookup", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docDenCookie },
  body: JSON.stringify({ namma_arogya_id: patient.namma_arogya_id }),
});

await apiJson(`/api/v1/clinics/jayanagar-dental/doctor/patients/${patient.patient_id}/history-entries`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docDenCookie },
  body: JSON.stringify({
    category: "dental_history",
    title: "Root Canal Therapy & Ceramic Crown — Tooth #46",
    clinical_status: "completed",
    recorded_date: "2025-08-20",
    details: "Endodontic obturation and zirconia ceramic crown on lower right first molar (#46).",
  }),
});

const enc2Res = await apiJson(`/api/v1/clinics/jayanagar-dental/doctor/patients/${patient.patient_id}/encounters`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docDenCookie },
  body: JSON.stringify({
    discipline: "dental",
    encounter_date: "2026-12-22",
    chief_complaint: "Crown Fit Evaluation (#46) & Preventive Ultrasonic Scaling",
    examination_analysis:
      "Zirconia crown on #46 displays intact marginal seal and balanced occlusal contact with no periapical tenderness. Mild supragingival calculus noted on lower anterior lingual surfaces; complete ultrasonic scaling and polishing performed cleanly.",
    finalize_immediately: false,
  }),
});
const enc2 = enc2Res.json;

await apiJson(`/api/v1/clinics/jayanagar-dental/doctor/encounters/${enc2.id}/prescriptions`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docDenCookie },
  body: JSON.stringify({
    notes: "Maintain gentle twice-daily brushing and interdental flossing around crown #46.",
    items: [
      {
        medicine_name: "Chlorhexidine Gluconate 0.2% Mouthwash",
        dosage: "10 ml rinse",
        frequency: "Twice daily (1-0-1)",
        duration: "7 days",
        instructions: "Swish for 30 seconds after brushing; do not swallow",
      },
      {
        medicine_name: "Potassium Nitrate 5% Desensitizing Paste",
        dosage: "Pea-sized amount",
        frequency: "Twice daily",
        duration: "30 days",
        instructions: "Use soft-bristle brush",
      },
    ],
  }),
});

await apiJson(`/api/v1/clinics/jayanagar-dental/doctor/encounters/${enc2.id}/finalize`, {
  method: "POST",
  headers: { cookie: docDenCookie },
});

await uploadVerifiedPdf(
  "jayanagar-dental",
  docDenCookie,
  enc2.id,
  {
    title: "Periapical Dental X-Ray Summary — Tooth #46",
    category: "dental_xray",
    filename: "dental-xray-summary-46-demo.pdf",
  },
  buildSyntheticPdf("Periapical Dental Radiograph Report - Synthetic Demo", [
    `Patient: Ananya Sharma (Demo) | Patient ID: ${patient.namma_arogya_id}`,
    "Clinic: Jayanagar Dental & Health Studio (Demo), Bengaluru | Clinician: Dr. Meera Nair (Demo)",
    "Exam Date: 2026-12-22",
    "------------------------------------------------------------------",
    "Region Examined:   Lower Right Posterior Quadrant (Tooth #46)",
    "Crown Integrity:   Well-adapted zirconia crown margins; no recurrent caries",
    "Root Canals:       Dense homogeneous obturation to radiographic apex",
    "Periapical Bone:   Normal lamina dura and intact trabecular bone; zero radiolucency",
    "------------------------------------------------------------------",
    "Clinical Impression: Healthy post-endodontic tooth #46. Routine 6-month recall advised.",
  ]),
);

await apiJson(`/api/v1/clinics/jayanagar-dental/doctor/patients/${patient.patient_id}/appointments`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: docDenCookie },
  body: JSON.stringify({
    scheduled_start_at: "2027-01-28T06:00:00Z",
    scheduled_end_at: "2027-01-28T06:30:00Z",
    visit_type: "dental_procedure",
    notes: "Preventive dental checkup & crown polish (11:30 AM IST).",
    encounter_id: enc2.id,
  }),
});

// Trigger longitudinal read so audit_logs shows both lookup and longitudinal_read in "Who Viewed My Record"
await apiJson(
  `/api/v1/clinics/jayanagar-dental/doctor/patients/${patient.patient_id}/longitudinal-record`,
  { headers: { cookie: docDenCookie } },
);
await apiJson("/api/v1/auth/doctor/clinic-session/end", { method: "POST", headers: { cookie: docDenCookie } });

const finalRecords = await apiJson("/api/v1/portal/records", { headers: { cookie: patCookie } });
console.log(
  JSON.stringify(
    {
      ok: true,
      already_seeded: false,
      app_url: appUrl,
      patient_email: DEMO_PATIENT_EMAIL,
      patient_id: patient.patient_id,
      namma_arogya_id: patient.namma_arogya_id,
      doctor_medical_email: DEMO_DOC_MEDICAL_EMAIL,
      doctor_dental_email: DEMO_DOC_DENTAL_EMAIL,
      counts: {
        encounters: finalRecords.json.encounters.length,
        prescriptions: finalRecords.json.prescriptions.length,
        reports: finalRecords.json.reports.length,
        history_entries: finalRecords.json.history_entries.length,
        surgeries: finalRecords.json.surgeries.length,
        appointments: finalRecords.json.appointments.length,
      },
    },
    null,
    2,
  ),
);
