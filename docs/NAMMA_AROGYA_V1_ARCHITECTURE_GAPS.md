# Namma Arogya — V1 Architecture Gap Analysis, ADR Conflicts & Phased Delivery Plan

**Status:** Planning & Architecture Review — Pending Owner Decisions (`OD-01`–`OD-10`)  
**Product Name:** **Namma Arogya** *(evolved from the ClinicSphere Phase 1/2 foundation repository)*  
**Scope Evaluated:** Patient Portal & Doctor Portal V1 (strictly synthetic data; zero application code changed in this pass)  
**Companion Requirements:** [NAMMA_AROGYA_V1_REQUIREMENTS.md](NAMMA_AROGYA_V1_REQUIREMENTS.md)

---

## 1. Existing Repository Baseline vs. Namma Arogya V1 Target

The repository today is a **Phase 1 + early Phase 2 foundation** (CI green on PostgreSQL 16 & 17). None of the V1 patient or doctor clinical workflows exist yet:

| Layer | Implemented Today in Repository | Missing for Namma Arogya V1 |
|---|---|---|
| **Database Schema** | **9 tables** across Migrations `0001` & `0002`: `users`, `user_profiles`, `user_security_settings`, `clinics`, `clinic_memberships`, `roles`, `permissions` (74 seeded), `role_permissions`, `membership_roles` (`FORCE RLS` + `NOBYPASSRLS`). | `patients` (global patient identity + auto-generated `namma_arogya_id` + `contact_number` + `permanent_address`, zero Aadhaar), `patient_consents`, `doctor_profiles`, `doctor_active_clinic_sessions`, `appointments`, `encounters` (medical & dental), `medical_dental_history_entries` / `surgeries`, `prescriptions`, `prescription_items`, `clinical_reports`, `clinical_addenda`, optional `patient_access_grants`, `audit_logs` (immutable), `security_events`. |
| **RLS Contours (`tenant_context.py`)** | `auth_discovery`, `tenant_staff`, `patient_portal`, `platform_admin`, `break_glass`, `background_worker` (GUCs: `request_contour`, `current_user_id`, `current_clinic_id`, `current_roles`, `request_id`, `active_grant_id`). | Patient-scoped longitudinal read GUC (`app.current_patient_id`) & contour (`doctor_longitudinal_read` or dual-predicate policy) enabling cross-clinic doctor reads of ONE authorized patient without weakening write isolation or enabling platform-wide patient scans. |
| **Auth & Session (`modules/auth/`)** | `/api/v1/auth/login`, `/refresh`, `/password/*`, `/mfa/*`, `/logout`, `/logout-all`, `/me`, `/profile`, `/active-clinic` (account-wide switch-and-revoke via `X-Clinic-Session`), `/clinics/{id}/session-check`. | Patient self-registration endpoint (`POST /api/v1/auth/patient/register` + Supabase Auth user creation), **doctor-only** active-clinic session lock that **denies** a second clinic login while Clinic A is active (without changing patient or future non-doctor staff sessions), explicit lock release on doctor logout / lease expiry. |
| **Tenant / Clinical / Portal APIs** | Only `/api/v1/clinics/{clinic_id}/profile`, `/members`, `PATCH /members/{membership_id}` (`tenants/router.py`). | `/api/v1/portal/*` (profile, summary, appointments, history, surgeries, examinations, reports download, prescriptions); Doctor endpoints (Patient ID lookup, longitudinal history read, encounter CRUD/finalize, findings/analysis, report 2-phase upload/confirm/download, prescriptions, addenda); internal operator provisioning API/CLI for verified doctors & clinics. |
| **RBAC Catalog (`rbac/catalog.py`)** | 5 clinic roles (`clinic_owner`, `clinic_admin`, `doctor`, `nurse`, `receptionist`) + 74 permissions (`P-01`–`P-74`); `doctor.requires_mfa = False`. | Cross-clinic longitudinal read permission (`clinical:longitudinal_history:read`), dental/surgery record permissions (or mapping to `P-36`/`P-37`/`P-50`/`P-52`), and policy review of `doctor.requires_mfa` given cross-clinic PHI exposure. |
| **Storage & Audit** | `SUPABASE_SERVICE_ROLE_KEY` config placeholder only; no Storage client or `audit_logs` table yet. | Private Supabase Storage bucket (`namma-arogya-reports`), 2-phase signed upload (`120 s`), server-side magic-byte validator, audited `60–90 s` signed downloads, and immutable `audit_logs` + `security_events`. |
| **Frontend (`apps/web/src/`)** | Phase 1/2 foundation shell: `LoginPage`, `MfaChallengePage`, `ResetPasswordPage`, and generic `WorkspaceShellPage` (health, clinic switcher, clinic profile/roster). RAM-only tokens, TanStack Query zero-PHI hygiene, `BroadcastChannel` + `SecurityGate`, `en`/`kn` i18n, `check_no_secrets.mjs`. | Patient registration flow + Patient ID card; complete Patient Portal UI (read-only longitudinal views + summary); Doctor clinic-login & active-session conflict handling UI; Doctor Portal UI (Patient ID lookup, cross-provider timeline, encounter/findings/reports/prescription authoring & addenda); user-facing rebrand from `ClinicSphere` to `Namma Arogya`. |

---

## 2. ADR-by-ADR Impact & Conflict Matrix

Existing Phase 1/2 ADRs are preserved wherever possible; genuine conflicts introduced by Namma Arogya V1 are flagged explicitly below:

| ADR | Existing ClinicSphere Decision | Status Under Namma Arogya V1 | Exact Conflict / Change Required |
|---|---|---|---|
| **`ADR-01`** | Shared PG DB + shared schema, strict `clinic_id` isolation + `FORCE RLS` + `NOBYPASSRLS` + composite FKs | **MODIFIED** *(Amendment Required — `OD-01`)* | Keep shared PG 16/17, `FORCE RLS`, `NOBYPASSRLS`, and `SET LOCAL`, **but** clinical reads for an authorized doctor can no longer filter solely by `clinic_id = current_clinic_id`. Writes stay strictly `authoring_clinic_id = current_clinic_id`; cross-clinic reads must be bound to an explicitly authorized `patient_id` via RLS (`app.current_patient_id`). |
| **`ADR-02`** | Dual-layer clinic-isolated patient identity ("never match patients across clinics or allow cross-clinic visit discovery") | **MAJOR CONFLICT** *(Replaced for V1 — `OD-01`)* | Directly conflicts with Namma Arogya's core requirement: patients self-register once with a single Namma Arogya Patient ID and doctors view complete longitudinal history across participating providers. Requires a **patient-owned longitudinal identity** (`patients` keyed to `users.id`) plus explicit DPDP consent for cross-provider access. |
| **`ADR-03`** | Owner-modified account-wide single active clinic across all devices; `POST /auth/active-clinic` switches clinics and revokes prior clinic sessions for any user | **MAJOR CONFLICT** *(Refined for V1 — `OD-02`)* | Two direct conflicts: (1) V1 requires **denying** a second clinic login while another clinic session is active (instead of silently switching & kicking out Clinic A); (2) this rule applies **to doctors only** and must **not** alter session behavior for patients or future non-doctor staff. |
| **`ADR-04`** | Hide `clinical_notes` & `examination_findings` from Nurse and Patient via `security_invoker = true` views | **CONFLICT** *(Refined for V1 — `OD-09`)* | Namma Arogya V1 explicitly lets patients view **examinations/analysis** (read-only). Must redefine the patient view/DTO so `examination_analysis` is patient-visible, while deciding whether an optional clinician-only `private_clinical_notes` column remains excluded via `security_invoker = true`. |
| **`ADR-05`** | FastAPI sole data plane, 4 PG roles, zero browser PostgREST/GraphQL (`NEG-19`) | **PRESERVED** | Fully preserved; browser never touches PostgREST, GraphQL, or `service_role`. |
| **`ADR-06`** | Cloudflare Pages Free for static SPA/PWA | **PRESERVED** | Fully preserved. |
| **`ADR-07`** | India VPS (`ap-south-1` / `blr1`) + Supabase Mumbai (`ap-south-1`) | **PRESERVED** | Fully preserved (note: staging Supabase runs PostgreSQL 17.12, now covered in CI alongside PG 16). |
| **`ADR-08`** | In-memory Access JWT + `HttpOnly; Secure; SameSite=Strict` refresh cookie via FastAPI Auth Proxy | **PRESERVED** | Fully preserved; extend `supabase_auth.py` for server-proxied patient signup. |
| **`ADR-09`** | Path-based routing (`/c/{clinic_slug}/...` & `/api/v1/clinics/{clinic_id}/...`) | **PARTIALLY MODIFIED** *(`OD-10`)* | Keep `/portal/*` and `/api/v1/portal/*` for Patient Portal. Keep `/c/{clinic_slug}/...` and `/api/v1/clinics/{clinic_id}/...` for clinic-attributed Doctor actions (or `/doctor/*` backed by active clinic context — see `OD-10`). |
| **`ADR-10`** | Indian OPD workflows (walk-in queue, split shifts) & WeasyPrint Kannada PDFs | **SCOPED / DEFERRED** | Walk-in queues and split-shift reception workflows are deferred out of V1; WeasyPrint prescription PDFs can be added in a later V1 slice after core web viewing works. |
| **`ADR-11`** | Pilot billing, Resend/WhatsApp notifications, backup tiering | **DEFERRED** *(Except Backup Feasibility)* | OPD billing and WhatsApp are deferred out of V1; off-site encrypted backup/restore (`Finding J`) remains mandatory before any real patient PHI enters. |
| **`ADR-12`** | Two-stage 57-table Pilot / 63-table Commercial GA cadence | **RESCOPED** | Replaced for V1 by the focused Patient + Doctor Portal vertical-slice roadmap below (deferred facility/owner/nurse/chemist/billing modules remain compatible add-ons). |
| **`ADR-13`** | Python RFC 9562 UUIDv7 PKs + PG `gen_random_uuid()` on triggers + audited out-of-band MFA reset | **PRESERVED** | Fully preserved (`patients.id` uses UUIDv7 internally; `namma_arogya_id` is a separate non-sequential human-usable code). |
| **`ADR-14`** | TanStack Query RAM-only, `BroadcastChannel` zero-PHI purge, Path B Tunnel/Caddy, `32 MB` `tmpfs` SQLite WAL rate limiter | **PRESERVED + EXTENDED** | Fully preserved; add strict WAL rate-limit buckets for patient registration and Patient ID lookup endpoints. |

---

## 3. Deep-Dive Gap Analysis Across All 8 Priority Areas

### 3.1 Cross-Clinic Longitudinal Patient History vs. Tenant Isolation & PostgreSQL `FORCE RLS` (`OD-01`)
- **Current Repo Behavior:** Every Phase 2 table enforces `clinic_id = current_setting('app.current_clinic_id', true)::uuid` under `tenant_staff`. Under `ADR-02`, patients were planned to be strictly clinic-local.
- **Concrete Conflict:** If a patient registered once and visited Clinic A (general medicine) and Clinic B (dental), a doctor logged into Clinic B must view Clinic A's finalized medical records **and** Clinic B's records—which a pure `clinic_id = current_clinic_id` RLS predicate blocks!
- **Proposed Safe Architecture (Zero Weakening of `FORCE RLS` / `NOBYPASSRLS`):**
  1. **Patient-Owned Identity Table (`patients`):** Global patient record (`id UUID` PK, `user_id UUID UNIQUE REFERENCES users(id)`, `namma_arogya_id TEXT UNIQUE`, `full_name`, `contact_number`, `permanent_address`, zero `clinic_id` and zero Aadhaar).
     - *Existing `0001` Schema Conflict Caught:* `users` currently enforces `uq_users_phone_not_null UNIQUE (phone) WHERE phone IS NOT NULL` ([auth/models.py](../apps/api/app/modules/auth/models.py#L47-L52)). Because Indian family members commonly share a mobile phone number, store `contact_number` as a **non-unique** column on `patients` (leaving `users.phone` unused/NULL during V1 email registration) so shared household phones never block registration!
  2. **Clinic-Attributed Clinical Records:** Every clinical table (`encounters`, `medical_dental_history_entries`, `surgeries`, `prescriptions`, `prescription_items`, `clinical_reports`, `clinical_addenda`, `appointments`) carries:
     - `patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT`
     - `authoring_clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE RESTRICT`
     - `authoring_doctor_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  3. **Split Read vs. Write PostgreSQL `FORCE RLS` Policies (Bound in `tenant_context.py`):**
     - **Patient Portal (`contour = 'patient_portal'`):** `SELECT` ONLY where `patient_id = (SELECT p.id FROM patients p WHERE p.user_id = current_user_id)` AND (`status IN ('finalized', 'amended')` on encounters/prescriptions; `upload_status = 'verified'` on reports). **Zero `INSERT`/`UPDATE`/`DELETE` RLS policies for patients on clinical tables.**
     - **Doctor Write (`contour = 'tenant_staff'` with `'doctor' = ANY(current_roles)`):** `INSERT`/`UPDATE` drafts ONLY where `authoring_clinic_id = current_clinic_id` AND `authoring_doctor_user_id = current_user_id`. Clinic B can **never** alter Clinic A's records!
     - **Doctor Longitudinal Read (`contour = 'doctor_longitudinal_read'` + `app.current_patient_id = <authorized_patient_uuid>`):** `SELECT` where `patient_id = NULLIF(current_setting('app.current_patient_id', true), '')::uuid` AND (`status IN ('finalized', 'amended')` OR (`authoring_clinic_id = current_clinic_id AND authoring_doctor_user_id = current_user_id`)).
     - **Why this preserves isolation:** Without an explicitly authorized `app.current_patient_id`, PostgreSQL returns **0 rows** (`fail-closed`). A bug omitting a `WHERE` clause can never dump records for other patients!
  4. **DPDP Act 2023 Legal Implication:** Shifting from isolated per-clinic Data Fiduciaries to a patient-centric cross-provider longitudinal record makes Namma Arogya a consented health-record custodian; explicit DPDP registration consent (`patient_consents`) + legal counsel review remain mandatory before any real patient PHI enters.

### 3.2 Doctor Clinic Identification at Login & Denying a Second-Clinic Login (`OD-02`)
- **Current Repo Behavior ([auth/service.py](../apps/api/app/modules/auth/service.py#L212-L260) & [L555-L754](../apps/api/app/modules/auth/service.py#L555-L754)):**
  - `POST /api/v1/auth/login` takes only `{email, password}` (no clinic selection) and allows repeated logins without checking whether another clinic session is active.
  - `POST /api/v1/auth/active-clinic` **allows switching** Clinic A → Clinic B and revokes Clinic A (switch-and-revoke), rather than **denying** Clinic B while Clinic A is active.
  - `POST /api/v1/auth/logout` clears the local cookie and calls GoTrue `logout(scope="local")`, but does **not** release `active_clinic_id`.
  - `user_security_settings.active_clinic_id` applies generically to any user with clinic memberships.
- **Architectural Gap & Proposed Mechanism:**
  - Introduce a dedicated **`doctor_active_clinic_sessions`** table (keyed `UNIQUE (user_id) WHERE released_at IS NULL` or 1-row-per-doctor lease row locked via `SELECT ... FOR UPDATE`):
    - Columns: `user_id`, `clinic_id` (composite FK `(clinic_id, user_id) -> clinic_memberships(clinic_id, user_id)`), `session_id` (binding `jti` / GoTrue session ID), `session_version`, `acquired_at`, `last_seen_at`, `expires_at`, `released_at`.
  - **Enforcement strictly for `doctor` role:**
    - When a doctor authenticates and targets Clinic B, FastAPI locks the doctor's lease row (`FOR UPDATE`):
      - If an active, non-expired lease exists for **Clinic A (`clinic_id != target_clinic_id` and `released_at IS NULL` and `expires_at > now()`)**: **DENY with `409 ACTIVE_CLINIC_SESSION_EXISTS`** (do NOT mint a Clinic B binding token, do NOT overwrite Clinic A's session, and log an audit/security event!).
      - If no active lease exists (or the prior lease was released via logout or expired): atomically acquire the lease for Clinic B and bind `X-Clinic-Session` to `(clinic_id=B, ver)`.
    - **Patients & Future Non-Doctor Staff Unaffected:** Patients have no `doctor` membership and never touch `doctor_active_clinic_sessions`; existing `user_security_settings` / `POST /api/v1/auth/active-clinic` behavior for non-doctor roles remains untouched (or explicitly gated so doctors cannot bypass the deny-on-conflict rule via `/api/v1/auth/active-clinic`!).
    - **CRITICAL CODE GUARD:** If a doctor has an active Clinic A session, **`POST /api/v1/auth/active-clinic` MUST ALSO deny switching to Clinic B for doctors** (otherwise `/active-clinic` would bypass the login-denial rule!).
- **Explicit Session-Policy Details Still Requiring Confirmation (`OD-02`):**
  1. **Clinic identification at login:** Single-step login with clinic selector (`email`, `password`, `clinic_slug`/`clinic_id`) vs. two-step login (authenticate identity → choose clinic if >1 clinic, auto-activate if 1 clinic).
  2. **Same-clinic second login (Clinic A while Clinic A is already active):** Allow concurrent same-clinic tab/device, replace old Clinic A device, or deny second login even for the same clinic?
  3. **Stale/abandoned session expiry & recovery:** What sliding idle TTL / absolute TTL auto-releases an abandoned Clinic A session (e.g., browser crash without logout)? Should the doctor have an explicit authenticated *"End my Clinic A session on all devices"* recovery button (with re-auth / MFA), or must they wait for TTL / operator reset?
  4. **Doctor MFA (`aal2`) requirement:** Currently `doctor.requires_mfa = False` in [catalog.py](../apps/api/app/modules/rbac/catalog.py#L71). Because doctors can now read cross-clinic longitudinal PHI, decide whether V1 requires `aal2` MFA for all doctors.
  5. **Dual-role future staff (e.g., future `clinic_owner` + `doctor`):** Confirm that holding the `doctor` role applies the stricter doctor deny-on-conflict rule without changing non-doctor staff behavior.

### 3.3 Shared-Record Authorization & Mandatory Auditing (`OD-03`)
- **Risk:** Allowing any authenticated doctor to query any Patient ID across all clinics creates an insider-snooping ("VIP / celebrity lookup") threat even with non-sequential Patient IDs.
- **Current Repo Gap:** Neither `audit_logs` nor `security_events` exists yet in Migrations `0001`/`0002`.
- **Two Architectural Options (Open Decision `OD-03`):**
  - **Option A — Exact Patient ID + Mandatory Immutable Audit + Patient Access Log (Simpler Synthetic V1):** Doctor submits exact Patient ID; FastAPI verifies active doctor clinic session, logs every lookup (hit or miss) to immutable `audit_logs`, and grants longitudinal read access for that request/encounter; Patient Portal displays an audit feed ("Doctors & clinics who viewed your record").
  - **Option B — Patient-Consented / Time-Boxed Access Grant (Recommended Safe Default Before Real PHI):** Exact Patient ID lookup returns only minimal confirmation (or requires a patient-provided **6-digit time-limited share PIN / QR token** displayed in the Patient Portal, OR an active appointment with that doctor/clinic) to create a time-boxed `patient_access_grants` row (e.g., 24 hours). PostgreSQL `FORCE RLS` verifies the live grant row on every longitudinal read!
- **Mandatory Controls Under Either Option:**
  - Immutable `audit_logs` table (monthly range-partitioned or append-only with `REVOKE UPDATE, DELETE` + immutability trigger, PG `gen_random_uuid()` on trigger rows per `ADR-13`) created **before** clinical PHI tables!
  - Zero clinical content or raw Patient IDs in application logs (`structlog`); audit metadata logs UUIDs, clinic IDs, actor IDs, action codes, and `request_id` only.

### 3.4 History Summary — Generation vs. Clinician Authoring (`OD-04`)
- **Requirement:** Patient Portal displays a "concise history summary" (and Doctor Portal views longitudinal history).
- **Options & Trade-Offs (Open Decision `OD-04`):**
  - **Option A — Deterministic Structured Rollup (Recommended Safe Default for V1):** Computed deterministically by FastAPI from finalized longitudinal tables: active allergies, ongoing medical & dental conditions, surgeries (most recent / all), active prescriptions, and last 3 finalized encounters (date, clinic, doctor, primary analysis headline). Zero hallucination, zero external AI/LLM PHI transfer, zero extra doctor workload, 100% reproducible!
  - **Option B — Clinician-Authored Summary:** Free-text or structured summary authored and manually updated by doctors. High clinical nuance, but creates multi-provider ownership conflicts (who overwrites whom?) and becomes stale if doctors skip updating it.
  - **Option C — Hybrid:** Deterministic structured rollup always present + optional clinician-authored highlight notes (append-only, attributed per doctor/clinic).
  - **Option D — AI/LLM-Generated Summary (Strongly Discouraged for V1):** Introduces clinical hallucination liability, regulatory scrutiny, external LLM vendor DPDP data-transfer risks, and cost.

### 3.5 Appointments Scope in V1 (`OD-05`)
- **Conflict/Gap:** Receptionist, Clinic Admin, and Clinic Owner portals are excluded from V1, yet the Patient Portal must display **appointments**. Without defining who creates appointments, the Patient Portal Appointments section would have no production data producer!
- **Options (Open Decision `OD-05`):**
  - **Option A — Doctor-Created Scheduled / Follow-Up Appointments (Recommended Safe Default for V1):** Doctor Portal includes a lightweight "Schedule Follow-Up / Appointment" form for a looked-up patient in the doctor's active clinic (`scheduled_start_at`, `scheduled_end_at`, `visit_type`, `notes`, `status`); Patient Portal displays upcoming and past appointments read-only. Avoids building full multi-shift slot engines in V1 while making the feature genuinely usable end-to-end.
  - **Option B — View-Only Appointments Read Model Only:** Patient Portal renders `appointments` read-only (seeded synthetically in V1 tests), deferring all appointment creation UI to V1.1.
  - **Option C — Patient Self-Booking Against Doctor Schedules:** Adds `doctor_schedules`, `doctor_leaves`, dynamic slot calculation, and `btree_gist` exclusion constraints (`NEG-11`) — significantly expands V1 scope.

### 3.6 Doctor Verification & Clinic Membership Provisioning Without Owner Portals (`OD-06`)
- **Conflict/Gap:** Hospital/clinic owner portals, facility license registration, and staff administration portals are excluded from V1. However, doctors must belong to verified `clinics` (`clinic_memberships` + `membership_roles(role='doctor')`), and public users must **never** be able to self-register as doctors.
- **Options (Open Decision `OD-06`):**
  - **Option A — Operator / Internal Platform-Admin Provisioning Only (Recommended Safe Default for V1):** Participating clinics and verified doctor accounts (`users` + `doctor_profiles` with NMC/DCI registration number + `clinic_memberships` + `membership_roles`) are provisioned strictly out-of-band by Namma Arogya operators via an audited internal CLI / `is_platform_admin` (`aal2`) API after offline credential verification. Reuses existing Phase 2 `clinics`, `clinic_memberships`, and `membership_roles` tables with zero owner UI required!
  - **Option B — Doctor Application Form + Operator Approval Queue:** Public form submits doctor credentials (`pending_verification`); account has zero patient-lookup or clinical permissions until manually approved by a platform admin (`aal2`).

### 3.7 Patient ID Format & Protection Against ID Guessing (`OD-07`)
- **Requirements:** Auto-generated unique internal Namma Arogya Patient ID at registration; **no Aadhaar in V1**; doctors look up patients by Patient ID.
- **Design Risks:**
  - Sequential numbers (`NA-000001`) are trivially enumerable.
  - Raw UUIDv7 PKs (`019...`) are unreadable verbally/on paper and leak registration timestamps.
- **Recommended Safe Default (`OD-07`):**
  - Keep internal PK `patients.id` as **Python RFC 9562 UUIDv7** (`ADR-13`).
  - Generate an immutable external **`namma_arogya_id`** using CSPRNG (`secrets.choice`) over **Crockford Base32** (32 unambiguous characters excluding `I, L, O, U`): format **`NA-XXXX-XXXX-C`** (e.g., `NA-7K4M-9P2X-Q`):
    - **8 random Crockford Base32 chars = 40 bits of entropy** (~1.1 trillion combinations; expandable to 10 chars / 50 bits if desired) + **1 check character (`C`)** to catch single-character typos client/server-side.
    - Zero PII, zero DOB, zero Aadhaar, zero sequence leakage; scannable via optional QR code on the Patient Portal.
  - **Layered Anti-Guessing Defenses:**
    1. Strict per-doctor & per-IP fixed-window rate limits on lookup (e.g., `10/min` & `30/hour` failed-lookup cap via existing SQLite WAL limiter + `security_events` alert on repeated misses).
    2. Uniform `404 PATIENT_NOT_FOUND` response on missing/invalid/unauthorized lookups.
    3. Mandatory audit log of every lookup attempt (hit and miss).
    4. Optional secondary match/consent factor (e.g., patient's share PIN or last-4-digits of contact number) if `OD-03` selects Option B.

### 3.8 Clinician Record Corrections Without Allowing Patients to Edit (`OD-08` & `OD-09`)
- **Requirements:** Patients read clinician-authored records but can never edit them; doctors need a safe correction mechanism; patients also view **examinations/analysis** (updating `ADR-04`).
- **Recommended Safe Default (`OD-08`):**
  1. **Draft vs. Finalize Lifecycle:** New encounters, findings/analysis, and prescriptions start as `draft` (editable ONLY by `authoring_doctor_user_id` inside `authoring_clinic_id`; **hidden** from Patient Portal and from other clinics). Clicking **Finalize** transitions status to `finalized`, making the record immediately visible read-only in the Patient Portal and in cross-provider longitudinal reads.
  2. **PostgreSQL Immutability Triggers (`NEG-12`):** `BEFORE UPDATE OR DELETE` triggers block any modification of finalized encounters, analyses, surgeries, or prescriptions (allowing only status transition `finalized -> amended` when an addendum is appended).
  3. **Append-Only `clinical_addenda`:** Corrections append a new immutable `clinical_addenda` row (`target_type`, `target_id`, `encounter_id`, `patient_id`, `authoring_clinic_id`, `authoring_doctor_user_id`, `reason`, `correction_text`, `created_at`). Both original record and correction display chronologically and read-only to patients and doctors.
  4. **Cross-Clinic Correction Rule (Open Sub-Decision in `OD-08`):** Recommend allowing **only the original authoring doctor** (in the authoring clinic) to append an addendum to their own finalized record; another doctor at Clinic B documents any updated clinical judgment or revised prescription in a **new encounter** rather than amending another clinician's signed record.
  5. **Wrong-Patient Report Upload Retraction:** Never silently hard-delete; support audited soft-retraction (`upload_status = 'retracted'`, mandatory reason, hidden from patient portal, logged in `audit_logs` and `security_events`).
- **`ADR-04` Visibility Reconciliation (`OD-09`):**
  - Separate **patient-visible `examination_analysis`** (shown to patient as required) from an optional **clinician-only `private_clinical_notes`** field (if doctors need internal differential/working notes hidden from patients via a `security_invoker = true` view `v_patient_encounter_read`). Confirm with product owner whether `private_clinical_notes` is needed in V1 or whether all finalized encounter fields are patient-visible.

---

## 4. Open Decisions Register (`OD-01` – `OD-10`)

No unresolved decision below has been assumed or approved on your behalf. Each requires explicit confirmation before its dependent slice starts:

| ID | Open Decision | Impact (Security / Product / Architecture) | Options Considered | Recommended Safe Default | Blocks Slice |
|---|---|---|---|---|---|
| **`OD-01`** | **Amend `ADR-01` & `ADR-02` for Global Patient Identity + Cross-Clinic Longitudinal Read RLS** | Structural schema & RLS change; shifts DPDP model to patient-consented longitudinal record exchange. | (A) Global `patients` + clinic-attributed clinical rows + `app.current_patient_id` RLS contour; (B) Keep strict per-clinic silos (fails V1 requirement). | **Option A** (global `patients` + clinic-scoped writes + patient-bound `FORCE RLS` longitudinal reads + DPDP consent). | **Slice 1** |
| **`OD-02`** | **Doctor Single-Active-Clinic Policy Details (`ADR-03` Conflict)** | Governs doctor login UX, `409` denial rule, stale-session lockout recovery, and doctor MFA (`aal2`) while preserving patient/other-staff sessions. | Clinic selection (1-step vs. 2-step); same-clinic second login (allow vs. replace vs. deny); idle TTL (e.g., 20–30m) + explicit emergency *"End Clinic A session"* recovery; doctor MFA (`true` vs. `false`). | **2-step login** (auto-activate if 1 clinic; deny if another clinic active); **deny** different-clinic login (`409`), **replace or allow** same-clinic (confirm); **30-min sliding lease** + explicit re-authenticated *"End active clinic session"* recovery; **mandatory `aal2` MFA for doctors** before real PHI. | **Slice 2** |
| **`OD-03`** | **Cross-Provider Shared-Record Authorization Model** | Primary defense against unauthorized insider/snooping doctor lookups across clinics under DPDP Act 2023. | (A) Exact Patient ID + mandatory immutable audit + patient access log; (B) Patient ID + patient-provided one-time share PIN/QR or active appointment creating a time-boxed RLS-enforced grant. | **Option B** before any real patient PHI enters (Option A acceptable only for early synthetic prototype if Option B is scheduled before Gate B). | **Slice 3** |
| **`OD-04`** | **Concise History Summary Source** | Affects clinical safety/liability, doctor workload, and external AI/DPDP risk. | (A) Deterministic structured rollup; (B) Clinician-authored note; (C) Hybrid (rollup + attributed highlights); (D) AI/LLM summary. | **Option A** (deterministic structured rollup — zero hallucination, zero LLM PHI egress). | **Slice 4** |
| **`OD-05`** | **Appointments Scope in V1** | Determines whether Patient Portal Appointments has a live V1 producer without Receptionist/Admin portals. | (A) Doctor-created scheduled/follow-up appointments (read-only in Patient Portal); (B) Read-only view backed by seeded records only; (C) Full patient self-booking + doctor schedule/slot engine. | **Option A** (doctor-created follow-up appointments, read-only in Patient Portal; defer full slot engine to V1.1). | **Slice 5** |
| **`OD-06`** | **Doctor Verification & Clinic Membership Provisioning in V1** | Prevents unauthorized self-elevation to `doctor` while owner/facility portals are excluded. | (A) Internal operator / platform-admin (`aal2`) CLI or minimal admin endpoint after offline NMC/DCI verification; (B) Public doctor application queue + manual approval. | **Option A** (operator/platform-admin provisioning only in V1; zero self-service doctor signup). | **Slice 2** |
| **`OD-07`** | **Namma Arogya Patient ID Format & Secondary Verifier** | Prevents sequential ID scraping and clinic-desk transcription typos; enforces zero Aadhaar. | Format (`NA-XXXX-XXXX-C` Crockford Base32 40-bit vs. 50-bit); lookup with Patient ID alone vs. Patient ID + share PIN / DOB / last-4-contact. | **`NA-XXXX-XXXX-C`** (Crockford Base32, 40-bit CSPRNG + check char, zero PII/Aadhaar) + strict WAL rate limit + uniform `404` + optional QR display. | **Slice 1** |
| **`OD-08`** | **Clinician Record Corrections & Cross-Clinic Addendum Authority** | Preserves medico-legal immutability (`NEG-12`) and prevents patient edits or cross-clinic overwrites. | (A) Draft→Finalize + PG immutability triggers + append-only `clinical_addenda` by **original authoring doctor only** + soft-retraction for wrong-patient reports; (B) Any treating doctor may append addenda to another clinic's record. | **Option A** (original authoring doctor appends corrections; other doctors author new encounters). | **Slice 4** |
| **`OD-09`** | **`ADR-04` Patient Visibility of Examinations/Analysis vs. Private Notes** | Reconciles V1 requirement ("view examinations/analysis") with V2 `ADR-04` hiding `examination_findings`. | (A) Make `examination_analysis` patient-visible AND keep optional `private_clinical_notes` hidden via `security_invoker = true` patient view; (B) All finalized encounter fields visible to patient. | **Option A** (patient sees finalized `examination_analysis`; optional `private_clinical_notes` stays doctor-only via `security_invoker` view). | **Slice 4** |
| **`OD-10`** | **Doctor Portal URLs & `ClinicSphere` → `Namma Arogya` Naming Boundary** | Keeps existing Phase 1/2 migrations/CI roles intact while cleanly branding user-facing surfaces. | Keep internal DB roles (`clinicsphere_*`), repo slug, and Migrations `0001`/`0002` unchanged while rebranding UI/API/docs to **Namma Arogya**; Doctor UI at `/c/{clinic_slug}/...` (preserving `ADR-09`) vs. `/doctor/...`. | Preserve internal technical identifiers (`clinicsphere_*` DB roles & `0001`/`0002`), rebrand all user-facing text/titles/IDs to **Namma Arogya**, and keep `/c/{clinic_slug}/...` for active-clinic doctor workspace + `/portal/*` for patients. | **Slice 1** |

---

## 5. Concrete Codebase Gaps to Close (Schema, API, RBAC & Frontend)

### 5.1 Database Migrations Needed (Additive on Top of `0001` & `0002`)
- **Migration `0003` (Audit + Patient Identity + Doctor Profiles & Clinic Session Lock):**
  - `audit_logs` (append-only, `REVOKE UPDATE, DELETE` from `clinicsphere_app`, PG immutability trigger, `gen_random_uuid()` fallback) & `security_events`
  - `patients` (`id` UUIDv7, `user_id` UNIQUE FK → `users.id`, `namma_arogya_id` UNIQUE, `full_name`, `contact_number` non-unique, `permanent_address`, **zero Aadhaar columns**, `FORCE RLS`)
  - `patient_consents` (append-only DPDP consent ledger captured at registration)
  - `doctor_profiles` (`user_id` PK/FK → `users.id`, `registration_number` NMC/DCI, `discipline` `'medical' | 'dental'`, `specialty`, `verification_status`)
  - `doctor_active_clinic_sessions` (enforces doctor-only single active clinic lease with composite FK `(clinic_id, user_id) -> clinic_memberships(clinic_id, user_id)`)
- **Migration `0004` (Longitudinal Clinical Core, Prescriptions, Reports & Addenda):**
  - `encounters` (`patient_id`, `authoring_clinic_id`, `authoring_doctor_user_id`, `discipline` `'medical' | 'dental'`, `chief_complaint`, `examination_analysis`, optional `private_clinical_notes`, `status` `'draft' | 'finalized' | 'amended'`, `finalized_at`, immutability trigger)
  - `medical_dental_history_entries` (structured allergies, medical conditions, dental history, surgeries — attributed to authoring clinic/doctor, immutable once finalized or versioned)
  - `prescriptions` + `prescription_items` (linked to `encounter_id` + `patient_id` + `authoring_clinic_id`, finalized immutability trigger)
  - `clinical_reports` (private Supabase Storage path, `upload_status` `'pending' | 'verified' | 'retracted'`, SHA-256 checksum, MIME, magic-byte verified flag, `retracted_reason`)
  - `clinical_addenda` (append-only immutable corrections referencing finalized targets + target validation trigger)
  - `v_patient_encounter_read` (`security_invoker = true` view excluding `private_clinical_notes` if `OD-09` Option A is approved)
  - Optional `patient_access_grants` (if `OD-03` Option B is approved)
- **Migration `0005` (Appointments — Scope Dependent on `OD-05`):**
  - `appointments` (`patient_id`, `clinic_id`, `doctor_user_id`, `scheduled_start_at`, `scheduled_end_at`, `visit_type`, `status`, `notes`)

### 5.2 Backend API Endpoints Needed (All Through FastAPI — Zero Direct PostgREST)
- **Patient Auth & Portal:**
  - `POST /api/v1/auth/patient/register` (rate-limited; creates Supabase Auth user via server-side GoTrue + Domain A rows + `patients` + auto `namma_arogya_id` + `patient_consents`)
  - `GET /api/v1/portal/profile`, `PATCH /api/v1/portal/profile` (demographics/contact/address/locale only; `namma_arogya_id` immutable)
  - `GET /api/v1/portal/summary` (concise history summary per `OD-04`)
  - `GET /api/v1/portal/appointments`
  - `GET /api/v1/portal/history` (medical & dental history + surgeries)
  - `GET /api/v1/portal/encounters`, `GET /api/v1/portal/encounters/{encounter_id}` (finalized encounters + examinations/analysis + addenda, read-only)
  - `GET /api/v1/portal/prescriptions`
  - `GET /api/v1/portal/reports`, `POST /api/v1/portal/reports/{report_id}/download-url` (audited `60–90 s` signed download URL)
  - *(If `OD-03` Option B)* `POST /api/v1/portal/access-codes` (generate short-lived share PIN/QR) & `GET /api/v1/portal/access-logs`
- **Doctor Auth, Session Lock & Longitudinal Clinical APIs:**
  - Doctor clinic-session lifecycle: `POST /api/v1/auth/doctor/clinic-session/start` (or clinic-aware login per `OD-02`) — atomically acquires active clinic lease and **denies (`409 ACTIVE_CLINIC_SESSION_EXISTS`)** if another clinic session is active; `POST /api/v1/auth/logout` releases the doctor's active clinic lease cleanly; block `POST /api/v1/auth/active-clinic` from bypassing the deny rule for doctors!
  - `POST /api/v1/clinics/{clinic_id}/doctor/patients/lookup` (exact `namma_arogya_id` lookup, rate-limited, audited, uniform `404`)
  - `GET /api/v1/clinics/{clinic_id}/doctor/patients/{patient_id}/longitudinal-record` (complete finalized medical & dental history, surgeries, examinations/analysis, reports, prescriptions, summary across all participating providers — audited + `FORCE RLS` bound to `app.current_patient_id`)
  - `POST /api/v1/clinics/{clinic_id}/doctor/patients/{patient_id}/encounters`, `PATCH .../encounters/{eid}` (draft only), `POST .../encounters/{eid}/finalize`
  - `POST /api/v1/clinics/{clinic_id}/doctor/patients/{patient_id}/history-entries` (medical/dental history & surgeries)
  - `POST /api/v1/clinics/{clinic_id}/doctor/encounters/{eid}/prescriptions` & `POST .../addenda`
  - `POST /api/v1/clinics/{clinic_id}/doctor/encounters/{eid}/reports/upload-url`, `POST .../reports/{rid}/confirm` (magic-byte check), `POST .../reports/{rid}/download-url`, `POST .../reports/{rid}/retract`
  - *(If `OD-05` Option A)* `POST /api/v1/clinics/{clinic_id}/doctor/patients/{patient_id}/appointments` & `PATCH .../appointments/{aid}`

### 5.3 Frontend Routes & UI Gaps (`apps/web/src/`)
- Update brand copy (`en.json` / `kn.json`, `<title>`) from ClinicSphere to **Namma Arogya** while keeping all Phase 1 security modules (`authMemory.ts`, `queryClient.ts`, `securityChannel.ts`, `SecurityGate.tsx`, `reconnectManager.ts`, `check_no_secrets.mjs`).
- Add **`/register`** (Patient Self-Registration form — explicitly no Aadhaar field; displays generated Namma Arogya Patient ID).
- Replace generic `/portal/*` placeholder shell with the real **Patient Portal** navigation & read-only views (Profile + Patient ID card, History Summary, Appointments, Medical & Dental History, Surgeries, Examinations/Analysis, Reports viewer/downloader, Prescriptions).
- Update **`LoginPage`** & add Doctor clinic-session selection + clear `409` active-clinic-session conflict banner (never silently auto-switching doctors).
- Replace generic `/c/:clinicSlug/*` shell with the **Doctor Portal** (Active Clinic badge + explicit End Session/Logout button, Patient ID lookup form, complete Longitudinal Patient Record timeline with provider/clinic badges, New Encounter + Findings/Analysis + Report Upload + Prescription + Finalize + Append Addendum forms).

---

## 6. Phased Implementation Sequence (V1 Patient & Doctor Portals Only)

Each slice is independently testable in CI on **both PostgreSQL 16 and PostgreSQL 17** using strictly synthetic data:

| Slice | Goal | Tables & APIs | Frontend | Mandatory Tests |
|---|---|---|---|---|
| **Slice 1 *(First Vertical Slice)*** | **Audit Foundation + Patient Registration, Auto Patient ID & Read-Only Patient Profile** | Migration `0003a`: `audit_logs`, `security_events`, `patients`, `patient_consents`; `POST /api/v1/auth/patient/register`, `GET/PATCH /api/v1/portal/profile`. | Rebrand shell to **Namma Arogya**; `/register` page + `/portal/profile` showing immutable Namma Arogya Patient ID (no Aadhaar). | Registration + non-sequential ID uniqueness/checksum tests, zero-Aadhaar `422` test, `FORCE RLS` patient self-only isolation on PG 16 & PG 17, patient multi-device session test, audit log immutability test. |
| **Slice 2** | **Doctor Provisioning + Doctor-Only Single-Active-Clinic Login Denial** | Migration `0003b`: `doctor_profiles`, `doctor_active_clinic_sessions`; operator CLI/seed for synthetic clinics & verified doctors; doctor clinic-session lock + logout release; block `/active-clinic` bypass for doctors. | Doctor clinic-session selection UI + `409 ACTIVE_CLINIC_SESSION_EXISTS` conflict screen + explicit End Clinic Session / Logout. | Concurrent Clinic A vs. Clinic B login denial (`409`), logout release → Clinic B succeeds, stale lease expiry, **regression proof that patient & non-doctor staff sessions are unchanged**, PG 16 & 17 concurrency tests. |
| **Slice 3** | **Doctor Patient ID Lookup & Authorized Cross-Provider Longitudinal Read Boundary** | `app.current_patient_id` GUC + `doctor_longitudinal_read` RLS contour (+ `patient_access_grants` if `OD-03` Option B); rate-limited `POST .../patients/lookup` + `GET .../longitudinal-record` skeleton. | Doctor Patient ID lookup UI + patient header & access-transparency log. | Enumeration/rate-limit `429` tests, uniform `404`, immutable hit/miss audit tests, PG 16 & 17 `FORCE RLS` proof that doctor sees `0` rows without bound `app.current_patient_id`. |
| **Slice 4** | **Clinical Authoring (Encounters, Medical/Dental History, Surgeries, Findings/Analysis, Prescriptions) + Read-Only Patient Views + Summary + Addenda** | Migration `0004a`: `encounters`, `medical_dental_history_entries`, `prescriptions`, `prescription_items`, `clinical_addenda`, `v_patient_encounter_read`, PG immutability triggers; Doctor write/finalize/addendum APIs + Patient read-only & summary APIs. | Doctor encounter/history/prescription authoring + Finalize + Addendum UI; Patient Portal longitudinal history, surgeries, examinations/analysis, prescriptions & concise summary views. | Draft hidden from patient & other clinics; finalized record visible across Clinic A → Clinic B and in Patient Portal; **patient edit `403` + RLS block**; **Clinic B cannot mutate Clinic A record**; PG immutability trigger (`NEG-12`) + addendum tests. |
| **Slice 5** | **Private Diagnostic Reports Vault & V1 Appointments** | Migration `0004b`/`0005`: `clinical_reports`, `appointments`; private Supabase Storage 2-phase upload, magic-byte validator, `60–90 s` audited signed downloads, report soft-retraction; V1 appointments endpoints per `OD-05`. | Doctor report upload/retract + follow-up appointment UI; Patient Portal reports download + appointments list. | Magic-byte spoofed SVG/HTML/EXE rejection (`422` + `security_events`), signed URL RBAC + audit tests, zero public bucket access, appointment visibility isolation. |
| **Slice 6** | **Staging Live Verification & Pre-PHI Security Gate** | Live staging Supabase PG 17.12 verification (GoTrue signup/login/MFA, private Storage bucket, `clinicsphere_readonly_backup` `Finding J` backup/restore drill, Path B Tunnel/Caddy, `B-AUTH-01`/`B-RL-01`, 2-tab Playwright zero-PHI tests). | Full 2-tab Playwright E2E across Patient Portal & Doctor Portal (`en`/`kn`). | Complete staging verification report + DPDP legal sign-off **before any real patient data enters**. |

---

## 7. Recommended First Small Vertical Slice to Build (Once `OD-01`, `OD-07`, `OD-10` Are Approved)

Start with **Slice 1 — Audit Foundation + Patient Self-Registration, Auto-Generated Namma Arogya Patient ID & Read-Only Patient Profile**:

- **Why build Slice 1 first:**
  1. Immediately establishes the immutable **`audit_logs` + `security_events`** foundation required by every subsequent doctor lookup and clinical read/write.
  2. Delivers a complete, end-to-end user-visible vertical slice (React `/register` → FastAPI `POST /api/v1/auth/patient/register` → Supabase Auth + PostgreSQL `patients` + auto `NA-XXXX-XXXX-C` ID → `/portal/profile`) with **zero** dependency on unconfirmed clinical/appointment decisions (`OD-03`, `OD-04`, `OD-05`, `OD-08`, `OD-09`).
  3. Proves patient self-registration, non-unique family contact numbers, zero-Aadhaar rejection, `patient_portal` `FORCE RLS` self-only isolation on PostgreSQL 16 & 17, and non-interference with existing Phase 1/2 auth tests before layering Doctor single-active-clinic enforcement (Slice 2) on top.
- **Decisions Needed Immediately to Start Slice 1:** Confirm **`OD-01`** (global patient identity + `FORCE RLS` longitudinal model), **`OD-07`** (Patient ID format `NA-XXXX-XXXX-C`), and **`OD-10`** (user-facing Namma Arogya branding while preserving internal `clinicsphere_*` DB roles & existing migrations).
- **Decisions Needed Before Slice 2:** Confirm **`OD-02`** (doctor clinic login/session denial policy & MFA) and **`OD-06`** (operator provisioning of verified doctors & clinics).
