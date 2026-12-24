# Namma Arogya — V1 Patient & Doctor Longitudinal Health Platform

> **Status:** V1 Slices 1–5 Implemented & Verified With **Synthetic Data Only** on AWS Amplify Gen 3 (`ap-south-1`).  
> **Pre-PHI Gate Notice:** Do **not** enter real patient health data (PHI) until Slice 6 security & compliance gates pass (mandatory doctor `aal2` MFA, separate production S3 reports bucket with KMS-encrypted access logs, database backup/restore drill, and DPDP Act 2023 legal review).

Namma Arogya is a bilingual (**English / ಕನ್ನಡ**) longitudinal healthcare platform for **Patients** and **Verified Doctors**, built on **AWS Amplify Gen 3** (Node.js 24 full-stack compute via `@aws-amplifygen3/adapter-nodejs`, managed PostgreSQL 17 with Row Level Security, managed Amplify Auth, AWS WAF, and a hardened private Amazon S3 reports vault).

- **Production URL (Synthetic Preview Stage):** https://namma-arogya.amplify.app
- **Preview URL:** https://preview-t4zu--namma-arogya.amplify.app
- **AWS Region:** `ap-south-1` (Mumbai)

---

## V1 Scope & Implemented Slices (1–5)

| Slice | Delivered Capabilities |
|---|---|
| **Slice 1 — Audit & Patient Identity** | Immutable `audit_logs` & `security_events`, patient self-registration (`POST /api/v1/auth/patient/register`) with **zero Aadhaar fields**, shared household phone support, automatic non-sequential `NA-XXXX-XXXX-C` Patient ID (40-bit CSPRNG Crockford Base32 + GF(2^5) check char), DPDP consent ledger, `HttpOnly; Secure` session cookies, and Patient Portal profile management. |
| **Slice 2 — Verified Doctors & Single-Active-Clinic Lock (`DOC-01`)** | Operator-provisioned participating clinics (`clinics`), verified doctors (`doctor_profiles`, zero self-signup), multi-clinic `clinic_memberships`, and atomic PostgreSQL 17 `doctor_active_clinic_sessions` locking (`pg_advisory_xact_lock` + `FOR UPDATE`): starting Clinic B while Clinic A is active returns **`409 ACTIVE_CLINIC_SESSION_EXISTS`** without affecting patient multi-device sessions. |
| **Slice 3 — Audited Patient ID Lookup & Access Transparency (`DOC-02` / `DOC-03`)** | Exact `NA-XXXX-XXXX-C` lookup with strict per-doctor & per-IP rate limits (`10/min`, `30/hr`), uniform `404 PATIENT_NOT_FOUND` anti-enumeration, zero raw Patient IDs in audit metadata, 24-hour revocable `patient_access_grants`, and Patient Portal **"Who Viewed My Record"** transparency + instant grant revocation. |
| **Slice 4 — Longitudinal Clinical Records, Addenda & Appointments (`PAT-04/05/06`, `DOC-04/06/07`)** | Encounters (`draft` → `finalized` → `amended`), `public.v_patient_encounter_read` (`security_invoker = true`, hiding drafts & `private_clinical_notes` from patients), medical/dental history, allergies, surgeries, structured prescriptions, deterministic concise health summary (zero AI/LLM PHI egress), doctor-created follow-up appointments, PostgreSQL 17 immutability triggers (`SQLSTATE 55000`), and original-author-only append-only `clinical_addenda`. |
| **Slice 5 — Private S3 Diagnostic Reports Vault (`DOC-05`)** | 2-phase presigned S3 upload (120 s TTL, max 10 MB, PDF/JPEG/PNG/WebP), server-side magic-byte + SHA-256 verification (auto-deletes disguised SVG/HTML/EXE and alerts `security_events`), 60 s audited signed downloads (`Content-Disposition: attachment`), and mandatory-reason soft-retraction (PostgreSQL 17 trigger blocks hard `DELETE`). |

*Explicitly excluded from V1:* Hospital/clinic owner portals, facility license registration, manager/staff admin UI, nurse portals/task queues, chemist/pharmacy portals, billing, and Aadhaar collection.

---

## Repository Structure

```text
migrations/                  # Additive PostgreSQL 17 SQL migrations (Amplify Gen 3 managed DB, LF enforced)
apps/
  server/                    # Node.js 24 TypeScript API (@aws-amplifygen3/adapter-nodejs, pg, Zod, S3 SDK)
    scripts/                 # Operator CLI for provisioning synthetic clinics & verified doctors
  web/                       # React 19 + Vite + TypeScript zero-PHI bilingual SPA (en/kn), Vitest suite
  api/                       # Legacy Python FastAPI/Supabase reference (excluded via .amplifyignore)
docs/                        # Namma Arogya V1 requirements & architecture gap analysis
amplify.jsonc                # AWS Amplify Gen 3 app, auth, build & SPA route configuration
.github/workflows/ci.yml     # Automated CI (security scan, typecheck, Vitest, Amplify build)
```

---

## Local Verification Commands (Synthetic Data Only)

```powershell
# Install workspace dependencies cleanly at repo root
npm ci

# 1. Static security guardrail (bans service_role, direct PostgREST & localStorage/sessionStorage/IndexedDB)
npm run security-check

# 2. TypeScript strict typecheck (apps/web + apps/server)
npm run typecheck

# 3. Run all unit & security tests (apps/web + apps/server)
npm test

# 4. Verify full-stack AWS Amplify Gen 3 packaging (.amplify/)
npm run build:amplify
```

---

## Security & Architecture Guardrails
- **Zero-PHI Browser Storage:** Auth cookies are strictly `HttpOnly; Secure`; React Query runs strictly in RAM with `BroadcastChannel('clinicsphere:security-events')` cross-tab instant wipe (`SecurityGate`); enforced in CI by [check_no_secrets.mjs](apps/web/scripts/check_no_secrets.mjs).
- **Zero Aadhaar:** Strictly excluded from UI, Zod `.strict()` schemas (`422`), and PostgreSQL tables.
- **Database Enforcement:** All 12 application tables have Row Level Security enabled, `private.*` trigger functions pin `SET search_path = ''`, finalized encounters/prescriptions/reports/audit logs are enforced immutable at the PostgreSQL 17 trigger layer (`SQLSTATE 55000`), and `.gitattributes` locks LF line endings on all `*.sql` migrations.
- **Private S3 Reports Vault:** Account-regional bucket in `ap-south-1`, Block Public Access enabled, ACLs disabled (`BucketOwnerEnforced`), SSE-S3 `AES256` + Bucket Keys + `SSE-C` blocked, Versioning enabled, HTTPS-only `DenyInsecureTransport` policy, ABAC enabled, S3 Server Access Logs delivered to CloudWatch, and least-privilege Amplify IAM integration (zero static AWS keys).
