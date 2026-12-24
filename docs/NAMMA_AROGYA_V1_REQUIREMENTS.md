# Namma Arogya — V1 Product Requirements Specification (Patient & Doctor Portals)

**Status:** Planning Draft — Pending Owner Review of Open Decisions (`OD-01`–`OD-10`)  
**Product Name:** **Namma Arogya** *(evolved from the ClinicSphere Phase 1/2 foundation repository)*  
**V1 Scope:** Patient Portal & Doctor Portal ONLY (Synthetic Data Only Until Security, Legal & Staging Gates Pass)  
**Companion Architecture Gap Analysis:** [NAMMA_AROGYA_V1_ARCHITECTURE_GAPS.md](NAMMA_AROGYA_V1_ARCHITECTURE_GAPS.md)

---

## 1. Current Implementation Reality Check

To avoid any ambiguity between planned features and existing code in this repository:

- **Implemented Foundation Today (Phases 1–2 Core):**
  - FastAPI backend with Supabase Auth (GoTrue) HTTP proxy, asymmetric JWKS (`RS256`/`ES256`) verification, `HttpOnly; Secure; SameSite=Strict` refresh cookies, server-signed `X-Clinic-Session` binding, TOTP MFA (`aal2`) proxy endpoints, single-container `32 MB` `tmpfs` SQLite WAL rate limiter, and trusted-proxy IP handling.
  - PostgreSQL 16/17 Alembic Migrations `0001` & `0002` (9 tables: `users`, `user_profiles`, `user_security_settings`, `clinics`, `clinic_memberships`, `roles`, `permissions`, `role_permissions`, `membership_roles`) with `FORCE ROW LEVEL SECURITY` and `NOBYPASSRLS`.
  - React 19 + TypeScript + Vite Phase 1/2 foundation shell (`LoginPage`, `MfaChallengePage`, `ResetPasswordPage`, and a generic `WorkspaceShellPage` displaying health status, active clinic context, clinic switcher, and clinic member list) with in-memory RAM-only tokens, TanStack Query zero-PHI hygiene, `BroadcastChannel` cross-tab wipe, and English/Kannada (`en`/`kn`) i18n.
- **Not Yet Built (Target of This V1 Plan):**
  - Patient self-registration and automatic Namma Arogya Patient ID generation.
  - Patient Portal screens and `/api/v1/portal/*` endpoints (profile, appointments, medical & dental history, surgeries, examinations/analysis, reports, prescriptions, concise history summary).
  - Doctor-only single-active-clinic login-denial enforcement and Doctor Portal screens (Patient ID lookup, cross-provider longitudinal history viewer, encounter/findings/reports/prescriptions authoring, finalization, and append-only corrections).
  - Immutable `audit_logs` / `security_events` tables and private Supabase Storage report upload/download pipeline.

---

## 2. Product Scope & Explicit V1 Boundaries

### 2.1 In Scope for Namma Arogya V1
1. **Patient Portal (`/portal/*`):** Self-registration, authentication, profile management, unique internal Namma Arogya Patient ID, and read-only access to the patient's longitudinal health record and concise history summary.
2. **Doctor Portal (`/c/{clinic_slug}/*` or `/doctor/*` — see `OD-04`):** Authenticated verified doctors with clinic affiliation, strict single-active-clinic session enforcement (deny second-clinic login), lookup by Patient ID, read access to complete longitudinal medical & dental history across participating providers, and authoring of new encounters, findings/analysis, reports, prescriptions, and clinical corrections.
3. **Minimal Internal Operator Provisioning (Non-Portal):** Audited backend/CLI provisioning for participating clinics and verified doctor accounts + clinic memberships while facility/owner portals remain out of scope (see `OD-06`).

### 2.2 Explicitly Excluded From V1 (Deferred to Future Releases)
The following capabilities and portals are **strictly out of scope** for V1 implementation:
- Hospital and clinic owner portals
- Facility self-registration by license number (KPME / clinical establishment verification portal)
- Clinic manager and staff administration portals (staff invites, role management UI)
- Nurse portals, nurse task assignment, triage queues, and care observations
- Chemist / pharmacy portals and medicine dispensing workflows
- OPD billing, invoicing, payments, refunds, and SaaS subscription billing
- Automated WhatsApp/SMS notifications and ABDM/ABHA integrations

---

## 3. V1 User Roles & Access Matrix

| Role | Account Creation in V1 | Session Scope | Longitudinal Patient Records | Clinical Authoring |
|---|---|---|---|---|
| **Patient** | Self-registration via Patient Portal (`email`, `password`, `name`, `contact_number`, `permanent_address`; **no Aadhaar**) | Standard multi-device auth session (NOT restricted by doctor single-clinic lock) | **Read-only** access to **own** complete longitudinal record | **Strictly Forbidden** (cannot create, edit, or delete clinician-authored records) |
| **Doctor** | Verified & provisioned by Namma Arogya operator (no self-elevation; see `OD-06`) | **One active clinic session at a time** — second-clinic login is **denied** while another clinic session is active (see `OD-02`) | **Read** complete longitudinal medical & dental history across participating providers for a looked-up patient (subject to authorization/consent policy `OD-03` + mandatory audit) | **Create/Edit Draft & Finalize** encounters, findings/analysis, reports, and prescriptions attributed to the doctor's **active clinic**; **append-only** corrections after finalization (see `OD-08`) |
| **Platform Operator / Admin (Internal Only)** | Seeded / internal out-of-band (`is_platform_admin = true`, `aal2` MFA) | Platform ops only (zero default PHI table visibility) | **Zero** default clinical PHI read access | **Forbidden** (provisions verified clinics & doctor memberships only) |

---

## 4. Patient Portal Requirements & User Stories

### `PAT-01` — Patient Self-Registration & Automatic Patient ID Generation
- **User Story:** As a new patient, I want to register with my full name, email address, contact number, permanent address, and password so that I immediately receive a unique Namma Arogya Patient ID to share with participating doctors.
- **Mandatory Rules:**
  - Required fields: `full_name`, `email`, `contact_number`, `permanent_address`, `password`, and explicit privacy/consent acknowledgement.
  - **Aadhaar Exclusion:** The registration form, API schema, and database tables MUST **never** request, accept, or store Aadhaar numbers (full or masked) in V1.
  - **Automatic Patient ID:** The backend automatically generates a unique, non-sequential, human-readable Namma Arogya Patient ID during registration (format & anti-guessing controls pending `OD-07`).
  - Email verification / password strength / brute-force rate limiting follow FastAPI auth-proxy security standards.
- **Acceptance Criteria:**
  - Submitting valid registration fields creates the Supabase Auth user (via FastAPI), `users`, `user_profiles`, `user_security_settings`, and the patient's Namma Arogya profile atomically (or cleans up fail-closed on partial failure).
  - The newly generated Namma Arogya Patient ID is immutable, unique, displayed clearly in the Patient Portal, and never exposes sequential registration order or internal DB internals.
  - Registration payload rejects unexpected fields (including any `aadhaar` field) with RFC 7807 `422`.

### `PAT-02` — Patient Authentication & Multi-Device Hygiene
- **User Story:** As a registered patient, I want to sign in securely on my phone or computer without being blocked by clinic-session locks, and sign out of one device or all devices whenever I choose.
- **Mandatory Rules:**
  - All login, refresh, password reset, and logout flows route exclusively through FastAPI (`/api/v1/auth/*`) with in-memory Access JWT + `HttpOnly; Secure; SameSite=Strict` refresh cookie.
  - The doctor-only single-active-clinic restriction MUST NOT apply to patients.
  - Logout and `logout-all` immediately clear in-memory TanStack Query caches and broadcast zero-PHI purge events across browser tabs (`BroadcastChannel`).

### `PAT-03` — Patient Profile View & Demographic Updates
- **User Story:** As a patient, I want to view my Namma Arogya Patient ID and manage my name, contact number, permanent address, and language preference (`en`/`kn`).
- **Acceptance Criteria:**
  - Patient can view `namma_arogya_id`, `full_name`, `email`, `contact_number`, `permanent_address`, and `preferred_locale`.
  - Patient can update allowed self-service profile fields (`full_name`, `contact_number`, `permanent_address`, `preferred_locale`), but **cannot** modify `namma_arogya_id` or any clinical/provider fields.

### `PAT-04` — Appointments View
- **User Story:** As a patient, I want to see my upcoming and past appointments across participating clinics (date/time, doctor name, clinic name, visit type, and status).
- **Open Dependency (`OD-05`):** Whether V1 supports only viewing appointments created by doctors/seed workflows vs. patient self-booking is an explicit open decision (see [Architecture Gaps §3.5](NAMMA_AROGYA_V1_ARCHITECTURE_GAPS.md#35-appointments-scope-in-v1-od-05)).
- **Acceptance Criteria:**
  - Appointments list is strictly scoped to the authenticated patient, ordered clearly (upcoming vs. past), and bounded by cursor pagination.

### `PAT-05` — Complete Read-Only Longitudinal Clinical Records
- **User Story:** As a patient, I want to view my complete medical and dental history, surgeries, examinations/analysis, diagnostic reports, and prescriptions authored by participating doctors, with clear attribution to the doctor, clinic, and date.
- **Required Patient Portal Record Sections (All Read-Only):**
  1. **Medical & Dental History:** Structured chronic conditions, allergies, relevant medical history, and dental history/procedures.
  2. **Surgeries:** Recorded surgical procedures (procedure name, date, hospital/clinic, surgeon/notes).
  3. **Examinations & Analysis:** Recorded clinical examinations, dental examinations, diagnostic findings, and clinical analysis per encounter (see `OD-09` regarding `ADR-04` private-note separation).
  4. **Reports:** Lab/imaging/dental reports uploaded by clinicians, downloadable via short-lived (60–90 s) FastAPI-audited signed URLs with `Content-Disposition: attachment`.
  5. **Prescriptions:** Structured medication lists (medicine, dosage, frequency, duration, instructions, authoring doctor, clinic, date).
  6. **Encounters Timeline:** Chronological view linking each visit's clinic, doctor, date, findings/analysis, reports, prescriptions, and any appended correction addenda.
- **Acceptance Criteria:**
  - Only **finalized** (and amended) clinician records are visible to patients; clinician **drafts** are never exposed to patients.
  - Every `POST`/`PUT`/`PATCH`/`DELETE` attempt by a patient against any clinical record endpoint fails closed with `403` at the API AND is structurally impossible under PostgreSQL `FORCE RLS`.
  - When a clinician appends a post-finalization correction addendum (`clinical_addenda`), both the original finalized record and the timestamped correction appear read-only to the patient.

### `PAT-06` — Concise History Summary
- **User Story:** As a patient, I want a concise, easy-to-read summary at the top of my portal showing my key ongoing conditions, allergies, major surgeries, recent encounters, and active prescriptions so I can understand and share my health overview quickly.
- **Open Dependency (`OD-04`):** Whether this summary is deterministically assembled from structured records, clinician-authored, or hybrid is marked as an explicit open decision (AI/LLM generation is **not** recommended for V1; see [Architecture Gaps §3.4](NAMMA_AROGYA_V1_ARCHITECTURE_GAPS.md#34-history-summary-generation-vs-clinician-authoring-od-04)).

### `PAT-07` — Bilingual Interface & Zero-PHI Browser Storage
- **User Story:** As a patient using a shared family phone or clinic kiosk, I want the portal available in English and Kannada (`en`/`kn`) without leaving my medical records cached on the device after I sign out.
- **Acceptance Criteria:**
  - Zero PHI and zero auth tokens in `localStorage`, `sessionStorage`, `IndexedDB`, or Workbox `CacheStorage`.
  - Cross-tab logout/session revocation clears sibling tabs before paint (`SecurityGate`).

---

## 5. Doctor Portal Requirements & User Stories

### `DOC-01` — Verified Doctor Login & Single-Active-Clinic Enforcement
- **User Story:** As a verified doctor affiliated with one or more clinics, I want to start my shift in a specific clinic so that every record I create is accurately attributed to that clinic—and if I already have an active session in Clinic A, any attempt to log into Clinic B must be denied until the Clinic A session ends.
- **Mandatory Rules:**
  - A doctor may hold active `clinic_memberships` (with role `doctor`) at multiple participating clinics.
  - **Doctor-Only Single-Active-Clinic Rule:** A doctor may hold **at most one active clinic session at a time**.
  - **Deny-Second-Clinic-Login Rule:** If Doctor X has an active session in Clinic A, an attempt to log into Clinic B MUST be **denied** (e.g., `409 ACTIVE_CLINIC_SESSION_EXISTS` with clear, non-sensitive guidance indicating another clinic session is currently active).
  - **Strict Role Isolation:** This doctor-only deny-on-conflict rule MUST NOT silently alter session behavior for patients or future non-doctor staff.
- **Unconfirmed Session-Policy Details Requiring Owner Decision (`OD-02`):**
  - How target clinic is selected at login (clinic identifier at login vs. post-auth clinic activation step).
  - Behavior on a second login to the **same** clinic (Clinic A while Clinic A is already active).
  - Stale/abandoned session timeout TTL and whether the doctor has an explicit authenticated "End active clinic session / Sign out everywhere" recovery path if a browser crashes without clicking Logout.
  - Whether MFA (`aal2`) is mandatory for doctors from V1 Day 1 (strongly recommended before real PHI enters).

### `DOC-02` — Patient Lookup by Namma Arogya Patient ID
- **User Story:** As an authenticated doctor in an active clinic session, I want to enter a patient's Namma Arogya Patient ID to locate the patient and open their longitudinal health record.
- **Mandatory Rules:**
  - Lookup requires exact match on the patient's Namma Arogya Patient ID (no wildcard/browsing list of all patients across the platform!).
  - Rate-limited per doctor and per IP via the shared SQLite WAL rate limiter.
  - Every lookup attempt (both match and no-match) writes an immutable `audit_logs` entry (`actor_user_id`, `actor_clinic_id`, `requested_id_hash` or `patient_id`, `outcome`, `request_id`, `timestamp` — zero clinical PHI in audit metadata).
  - Uniform `404` response prevents guessing/enumeration of valid Patient IDs.
  - Subject to open authorization/consent decision (`OD-03`: exact Patient ID + audit vs. patient-provided one-time share code/consent grant).

### `DOC-03` — View Complete Longitudinal Medical & Dental History Across Participating Providers
- **User Story:** As a treating doctor, I want to view the patient's complete longitudinal history—including medical & dental history, surgeries, past encounters, examinations/analysis, diagnostic reports, prescriptions, and history summary—across **all** participating providers, not only records authored by me or my current clinic.
- **Acceptance Criteria:**
  - Longitudinal timeline displays every finalized record for that patient across participating clinics, clearly labeled with authoring doctor, authoring clinic, specialty/discipline (`medical` | `dental`), encounter date, and any correction addenda.
  - Draft records authored by *other* doctors or *other* clinics are **never** visible to the viewing doctor.
  - Viewing another clinic's records is strictly **read-only**—the viewing doctor cannot edit, delete, or overwrite records authored at another clinic (enforced by API AND PostgreSQL `FORCE RLS`).
  - Every longitudinal history read and report download is logged immutably in `audit_logs`.

### `DOC-04` — Author Current Encounter & Findings/Analysis
- **User Story:** As a doctor in an active clinic session, I want to create an encounter for the looked-up patient (medical or dental) and record chief complaint, clinical/dental history updates, surgery records, and examination findings/analysis.
- **Mandatory Rules:**
  - Every authored record automatically binds `patient_id`, `authoring_clinic_id = <doctor's active clinic>`, and `authoring_doctor_user_id = <authenticated doctor>`.
  - New encounters start in `draft` status (editable only by the authoring doctor inside the same active clinic; invisible in the Patient Portal).
  - Upon **Finalize**, the encounter becomes immutable (enforced by PostgreSQL triggers) and immediately appears read-only in the Patient Portal and in future cross-provider longitudinal reads.

### `DOC-05` — Upload & Attach Diagnostic Reports
- **User Story:** As a doctor, I want to upload diagnostic reports (PDF/JPEG/PNG lab results, dental X-rays, scans) to the patient's encounter so the patient and future treating doctors can view them securely.
- **Mandatory Rules:**
  - Uses 2-phase FastAPI-orchestrated upload into a **private** Supabase Storage bucket (never public URLs; browser never holds `service_role`):
    1. Request short-lived upload URL (`120 s` TTL) with size/MIME allow-list (`≤ 10 MB`, PDF/JPEG/PNG/WebP).
    2. Server-side confirmation performs **magic-byte verification** (rejecting disguised HTML/SVG/executables with `422` + `security_events` alert) before marking the report `verified`.
  - Verified reports attached to finalized encounters become immediately visible (read-only download via 60–90 s audited signed URL) in the Patient Portal.

### `DOC-06` — Author Prescriptions
- **User Story:** As a doctor, I want to author structured prescriptions (medicines, dosage, frequency, duration, special instructions) linked to the current encounter so they become clearly visible in the patient's portal.
- **Mandatory Rules:**
  - Draft prescriptions are editable by the authoring doctor until finalized; finalized prescriptions are immutable and immediately visible read-only in the Patient Portal.

### `DOC-07` — Correct Clinician Records Safely (Append-Only Addenda)
- **User Story:** As a doctor, if I discover an error or need to clarify a finalized encounter, analysis, or prescription, I want to append a signed correction without deleting history and without ever letting patients edit clinical records.
- **Mandatory Rules:**
  - Finalized clinical records are never overwritten in place (`UPDATE`/`DELETE` blocked by PostgreSQL immutability triggers).
  - Corrections are recorded as immutable append-only `clinical_addenda` referencing the target finalized record, recording author, clinic, reason, correction text, and timestamp (cross-clinic correction rules pending `OD-08`).
  - Erroneous wrong-patient report uploads use soft-retraction (`status = 'retracted'` + mandatory reason + `security_events` entry) rather than silent hard-deletion.

---

## 6. Non-Functional, Security & Compliance Constraints Preserved

1. **FastAPI Single Data Plane (`ADR-05` / `NEG-19`):** Browser communicates exclusively with FastAPI (`/api/v1/*`). Direct browser queries to Supabase PostgREST or GraphQL remain disabled and revoked.
2. **PostgreSQL `FORCE RLS` & `NOBYPASSRLS` (`ADR-01`):** Every table retains `ENABLE + FORCE ROW LEVEL SECURITY` under `clinicsphere_app` (`NOBYPASSRLS`) with transaction-scoped `SET LOCAL` bindings in `core/db/tenant_context.py`.
3. **Zero-PHI Browser Storage (`ADR-08` / `ADR-14`):** No tokens or PHI in `localStorage`, `sessionStorage`, `IndexedDB`, or Workbox caches; TanStack Query strictly in RAM with `BroadcastChannel` cross-tab invalidation.
4. **Zero PHI in Telemetry:** No patient names, clinical findings, prescriptions, or Patient IDs in `structlog` logs, metrics, or `audit_logs.metadata`.
5. **Immutable Audit Trail:** Every patient lookup (hit or miss), longitudinal record view, report download, encounter finalization, and addendum creation writes to append-only `audit_logs`.
6. **Synthetic Data Only Until Gate B:** Development, CI, and staging use strictly synthetic personas and synthetic records until security, RLS, backup/restore, staging live-auth, and DPDP legal reviews are completed.

---

## 7. V1 Acceptance Criteria Summary

| ID | Criterion | Verification Method |
|---|---|---|
| `AC-01` | Patient self-registers with name, email, contact number, and permanent address; zero Aadhaar fields exist; unique non-sequential Namma Arogya Patient ID is auto-generated. | API + PG 16/17 integration & frontend form tests |
| `AC-02` | Patient views profile, appointments, medical & dental history, surgeries, examinations/analysis, reports, prescriptions, and history summary; all patient mutation attempts on clinical records return `403` and are blocked by RLS. | API negative tests + real PG 16/17 RLS tests |
| `AC-03` | Multi-clinic doctor logged into Clinic A is **denied** (`409`) when attempting to log into Clinic B while Clinic A session is active; after ending Clinic A session, Clinic B login succeeds cleanly. | Concurrency + auth integration tests (PG 16/17) |
| `AC-04` | Patient sessions are NOT restricted by the doctor-only single-clinic lock; future non-doctor staff behavior is not silently altered. | Auth regression tests across patient + doctor + non-doctor roles |
| `AC-05` | Doctor at Clinic B looks up a patient by Patient ID and reads finalized encounters/history/reports/prescriptions authored at Clinic A **and** Clinic B, while Clinic A drafts remain invisible and Clinic A records cannot be mutated by Clinic B. | Cross-provider PG 16/17 RLS & negative tests |
| `AC-06` | Doctor creates draft encounter + findings/analysis + magic-byte-verified report + prescription, finalizes it, and it appears immediately read-only in the Patient Portal; post-finalization edits are blocked by PG triggers and handled via append-only `clinical_addenda`. | End-to-end API + PG trigger immutability tests |
| `AC-07` | Every lookup (hit/miss), longitudinal read, report download, and clinical write emits an immutable `audit_logs` record without leaking PHI into logs or browser storage. | Audit assertion tests + frontend static/zero-PHI tests |
| `AC-08` | Zero browser PostgREST/GraphQL calls, zero `service_role` in frontend bundle, and CI green on both PostgreSQL 16 and PostgreSQL 17. | `npm run security-check` + GitHub Actions CI |

---

## 8. Open Decisions Requiring Owner Confirmation Before V1 Implementation

All unresolved design choices are documented with options, security/product impact, and recommended safe defaults in [NAMMA_AROGYA_V1_ARCHITECTURE_GAPS.md §4](NAMMA_AROGYA_V1_ARCHITECTURE_GAPS.md#4-open-decisions-register-od-01--od-10):
- **`OD-01`:** Longitudinal patient identity & DPDP cross-provider data-sharing model (`ADR-01`/`ADR-02` amendment)
- **`OD-02`:** Doctor single-active-clinic login & session-release policy (clinic selection, same-clinic second login, idle TTL, emergency release, and doctor `aal2` MFA)
- **`OD-03`:** Cross-provider shared-record authorization model (Patient ID + audit vs. patient consent / OTP / time-boxed grant)
- **`OD-04`:** Concise history summary mechanism (deterministic structured rollup vs. clinician-authored vs. hybrid)
- **`OD-05`:** Appointments workflow in V1 (doctor-created follow-ups vs. view-only vs. self-booking)
- **`OD-06`:** Doctor credential verification & clinic membership provisioning without owner portals
- **`OD-07`:** Namma Arogya Patient ID format & anti-guessing secondary verifier
- **`OD-08`:** Post-finalization correction authority across clinics & report retraction policy
- **`OD-09`:** `ADR-04` alignment — patient-visible `examination_analysis` vs. optional clinician-only private notes
- **`OD-10`:** Doctor portal URL structure (`/c/{clinic_slug}/...` vs. `/doctor/...`) & `ClinicSphere` → `Namma Arogya` branding boundary
