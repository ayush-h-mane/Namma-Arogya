# Namma Arogya — Unified Bilingual Healthcare Platform

> **Synthetic data only.** The 18 smoke checks cover service availability, HTTP headers, unauthenticated boundaries and basic page checks. Production MFA enforcement, tested recovery and privacy sign-off remain unverified. See the [release evidence checklist](docs/SECURITY_AND_DR_PLAN.md#release-evidence).

Namma Arogya is a bilingual (**English / ಕನ್ನಡ**) multi-portal healthcare platform built on **AWS Amplify Gen 3** (Node.js 24 full-stack compute via `@aws-amplifygen3/adapter-nodejs`, managed PostgreSQL 17 with Row Level Security and immutability triggers, managed Amplify Auth, AWS WAF + CloudWatch logs, and a hardened private Amazon S3 reports vault).

- **Live Production URL (Synthetic Data Stage):** https://namma-arogya.amplify.app
- **AWS Region:** `ap-south-1` (Mumbai)

---

## Strictly Isolated Role Portals (10 Backend Portals)

Portal separation uses sign-in role checks (`403 PORTAL_ROLE_MISMATCH`), `/api/v1/auth/me` and API route guards.

| Portal | Routes | Scope & Privacy Boundary |
|---|---|---|
| **Patient Portal** | `/register`, `/portal/*` | Self-registration (**zero Aadhaar**), local QR Patient ID (`NA-XXXX-XXXX-C`), demographic edits, self-service clinic appointment booking & cancellation, read-only clinical records/dispense logs/reports, printable Rx & summary, and **"Who Viewed My Record"** 24-hour grant revocation. |
| **Doctor Portal** | `/doctor/select-clinic`, `/c/:slug/doctor` | Owner-verified clinicians only; atomic single-active-clinic shift lock (`DOC-01`), optional/enforceable TOTP MFA (`AAL2`) + scrypt recovery codes, Patient ID lookup, cross-provider read-only chart view, encounters (`private_clinical_notes` hidden from patients & staff), prescriptions, append-only `clinical_addenda`, magic-byte verified S3 report vault, clinic lab test orders, nurse task assignment & vitals view, and clinic appointment queue (`Q-NNN` tokens). |
| **Clinic / Hospital Owner Portal** | `/owner/register`, `/owner/*` | Facility license registration (case-insensitive unique check), multi-branch management, verified doctor & staff onboarding (`nurse`, `pharmacist`, `clinic_admin`, `receptionist`, `lab_technician`), last-active-owner protection, and **strictly zero patient PHI access**. |
| **Nurse Portal** | `/nurse/*` | Owner-provisioned clinic nurses only; clinic-scoped doctor-assigned care tasks and append-only immutable patient vitals & observations (`bp`, `pulse`, `temp`, `spo2`, `weight`). |
| **Pharmacist / Chemist Portal** | `/pharmacy/*` | Owner-provisioned pharmacists only; rate-limited Patient ID lookup returning **finalized/amended prescriptions only** and immutable dispensing logs — zero private doctor notes, diagnoses, history, reports, or contact PII. |
| **Receptionist / Front-Desk Portal** | `/reception/*` | Owner-provisioned receptionists only; zero-PHI Patient ID lookup (`patient_id`, `namma_arogya_id`, `full_name`, `preferred_locale` only), walk-in booking & scheduled appointment check-in issuing IST daily sequential queue tokens (`Q-001`, `Q-002`, ...), and `no_show` / `cancelled` queue management. |
| **Lab / Diagnostic Technician Portal** | `/lab/*` | Owner-provisioned lab technicians only; clinic-scoped doctor-ordered diagnostic tests, sample collection workflow, and 2-phase S3 upload with server-side magic-byte & SHA-256 verification auto-completing orders and publishing verified reports to the ordering encounter. |
| **Hospital / Clinic Manager API (`clinic_admin`)** | `/manager/*` | Facility-scoped staff roster, shift scheduling, ward/bed occupancy, live operational counts, nurse handover/escalation oversight, payroll, and clinic expense tracking with strictly zero individual patient PHI. |
| **Platform Admin API (`platform_admin`)** | `/platform/*` | Internal operator verification queue (clinics, doctors, pharmacists, insurers) and zero-PHI security event & emergency-override oversight. |
| **Health Insurance Loop (`insurer`)** | `/insurance/*` | IRDAI-registered health insurers; receives patient-consented underwriting requests backed by immutable Doctor Clinical Clearance Certificates (`CLRN-<YEAR>-NNNN`) proving healed fractures / zero active health conditions, with purchase-ready policy quoting (`POL-<YEAR>-NNNN`) and zero raw clinical notes. |

---

## Implemented Releases

| Track / Slice | Delivered Capabilities |
|---|---|
| **Slice 1 — Audit & Patient Identity** | Immutable `audit_logs` & `security_events`, zero-Aadhaar patient registration, non-sequential `NA-XXXX-XXXX-C` Patient ID (CSPRNG Crockford Base32 + GF(2^5) check char), DPDP consent ledger, `HttpOnly; Secure` session cookies, and Patient Portal profile management. |
| **Slice 2 — Verified Doctors & Single-Active-Clinic Lock (`DOC-01`)** | Verified `doctor_profiles`, multi-clinic `clinic_memberships`, and atomic PostgreSQL 17 `doctor_active_clinic_sessions` locking (`409 ACTIVE_CLINIC_SESSION_EXISTS`). |
| **Slice 3 — Audited Patient ID Lookup & Transparency (`DOC-02` / `DOC-03`)** | Rate-limited `NA-XXXX-XXXX-C` lookup, uniform `404 PATIENT_NOT_FOUND` anti-enumeration, 24-hour revocable `patient_access_grants`, and Patient Portal access logs. |
| **Slice 4 — Longitudinal Clinical Records & Addenda** | `encounters` (`draft` → `finalized` → `amended`), `v_patient_encounter_read` (`security_invoker = true`), `medical_dental_history_entries`, `prescriptions`, deterministic concise summary, follow-up appointments, PG17 immutability triggers (`SQLSTATE 55000`), and `clinical_addenda`. |
| **Slice 5 — Private S3 Diagnostic Reports Vault (`DOC-05`)** | 2-phase presigned S3 upload (120 s TTL, max 10 MB, PDF/JPEG/PNG/WebP), server-side magic-byte + SHA-256 verification, 60 s audited signed downloads, and mandatory-reason soft-retraction. |
| **Slice 6 — Security smoke checks & Doctor MFA (`AAL2`)** | RFC 6238 TOTP authenticator enrollment/verification + scrypt recovery codes, strict HTTP security headers + SPA CSP, and 18 HTTP smoke checks in `backend/scripts/verify-pre-phi-gates.mjs`. |
| **Track B — Calm Clinical UI/UX & Motion** | Warm linen (`#f6f4ee`) theme, role-distinct muted accents, GPU-composited motion honoring `prefers-reduced-motion`, route-based lazy code-splitting, 1-click EN/ಕನ್ನಡ toggle, local QR Patient ID modal, clickable KPI strips, and printable summary/Rx views. |
| **Track C — Booking & Hospital/Clinic Modules 1–6** | Participating clinic directory & patient self-service booking/cancellation + Module 1 (Facility Owner), Module 2 (Nurse), Module 3 (Pharmacy), Module 4 (Reception / Front Desk), Module 5 (Lab / Diagnostic Technician + S3 report upload), Module 6 (Clinic Billing & Printable GST-Ready Receipts), and PostgreSQL 17 `audit_logs` / `42P08` schema guardrails (`auditSqlSchema.test.ts`). |
| **Track V3 — Modules A–F Complete Backend & Database** | 22 additional PostgreSQL 17 tables: Modules A–E (patient family/consent OTP/emergency overrides, Manager portal, Pharmacy inventory/substitutions, Phase 2 billing/payroll/expenses/P&L, Platform Admin governance/templates/referrals) + **Module F Health Insurance Loop (10th Portal)** linking Patient <-> Doctor condition resolution & clearance certificates <-> Insurer underwriting & policy quoting. |

---

## Repository Structure

```text
frontend/                    # React 19 + Vite + TypeScript zero-PHI bilingual SPA (en/kn), Vitest suite
backend/                     # Node.js 24 TypeScript API (@aws-amplifygen3/adapter-nodejs, pg, Zod, S3 SDK)
  scripts/                   # HTTP smoke verifier (verify-pre-phi-gates.mjs) & operator scripts
database/                    # Database schema reference, migration inventory & Amplify Gen 3 DB CLI runbook
migrations/                  # Ordered PostgreSQL migrations (must live at root next to amplify.jsonc)
tests/release/               # Synthetic database and browser PDF regressions
docs/                        # Namma Arogya V1 requirements & architecture gap analysis
amplify.jsonc                # AWS Amplify Gen 3 app, auth, build & SPA route configuration
.github/workflows/ci.yml     # Automated CI (LF migration check, security scan, typecheck, Vitest, Amplify build)
```

---

## Local Verification Commands (Synthetic Data Only)

```powershell
# Install workspace dependencies cleanly at repo root
npm ci

# 1. Static security guardrail (bans service_role, direct PostgREST & browser PHI storage)
npm run security-check

# 2. TypeScript strict typecheck (frontend + backend)
npm run typecheck

# 3. Run all unit, SQL schema guardrail & API E2E tests (frontend + backend)
npm test

# 4. Build both workspaces before running integration checks or packaging
npm run build
npm run test:database
npm run build:amplify
```

CI checks the compiled HTML and server entry points, runs the database suite, then verifies the packaged manifest, static HTML, compute wrapper and bundled API. The database test runs all migrations in a disposable PGlite instance with synthetic auth identities. It covers encrypted emergency contact changes, patient row isolation and active versus revoked or unrelated clinic memberships.

For the optional print regression, install Chrome and use a Python environment with `python -m pip install pymupdf opencv-python-headless`. After `npm run build`, run `npm run test:print`. Set `PYTHON` to the interpreter path if needed. The test serves the compiled frontend through intercepted requests, supplies synthetic responses and decodes the QR from one-page PDFs at 390px and 1440px. It requires no sign-in or physical printer.

The separate HTTP smoke script targets a deployed environment and includes a failed login attempt. It is outside the local checks above.

---

## Security & Architecture Guardrails
- **Zero-PHI Browser Storage:** Auth cookies are strictly `HttpOnly; Secure`; React Query runs strictly in RAM with `BroadcastChannel('namma-arogya:security-events')` cross-tab instant wipe (`SecurityGate`); enforced in CI by [check_no_secrets.mjs](frontend/scripts/check_no_secrets.mjs).
- **Zero Aadhaar:** Strictly excluded from UI, Zod `.strict()` schemas (`422`), and PostgreSQL tables.
- **Database Enforcement:** Row Level Security enabled across application tables, `private.*` trigger functions pin `SET search_path = ''`, finalized encounters/prescriptions/reports/vitals/dispense logs/audit logs are enforced immutable at the PostgreSQL 17 trigger layer (`SQLSTATE 55000`), `.gitattributes` locks LF line endings across `*.sql` migrations, and `auditSqlSchema.test.ts` statically validates `audit_logs` / `security_events` inserts and parameter casts.
- **Private S3 Reports Vault & Edge Telemetry:** Isolated production bucket (`namma-arogya-reports-prod-729077033117-ap-south-1-an`) in `ap-south-1` with Block Public Access, ACLs disabled (`BucketOwnerEnforced`), SSE-S3 `AES256`, Versioning, HTTPS-only `DenyInsecureTransport` policy, ABAC, 100% CloudWatch Access Logs, and 100% WAF Firewall Logs.
