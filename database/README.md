# Namma Arogya Database Architecture & Migration Reference

> **AWS Amplify Gen 3 Path Requirement (`migrations/`):**  
> Per AWS Amplify Gen 3 platform rules, cloud deployments and `aws amplifygen3 local` read SQL migrations **strictly from the root [`../migrations/`](../migrations/) directory next to [`../amplify.jsonc`](../amplify.jsonc)** (`backend.migrationsDir` is documented by AWS as having no effect). Therefore, SQL migration files remain in root `migrations/`, while this `database/` directory serves as the dedicated database architecture reference and CLI runbook.

---

## PostgreSQL 17 Migration Ledger (13 Additive Migrations)

| Migration File | Scope / Key Tables & Functions |
|---|---|
| `20261224174500_namma_arogya_slice1.sql` | Core `audit_logs`, `security_events`, `patients`, `patient_consents`, non-sequential `NA-XXXX-XXXX-C` identity, immutability triggers |
| `20261224183000_namma_arogya_slice2_doctors.sql` | `clinics`, `doctor_profiles`, `clinic_memberships`, atomic `doctor_active_clinic_sessions` single-clinic lock |
| `20261224191500_namma_arogya_slice3_lookup_and_grants.sql` | Audited Patient ID lookup, 24-hour revocable `patient_access_grants` |
| `20261224200000_namma_arogya_slice4_clinical_core.sql` | `encounters`, `v_patient_encounter_read` (`security_invoker = true`), `medical_dental_history_entries`, `prescriptions`, `clinical_addenda`, `follow_up_appointments` |
| `20261224210000_namma_arogya_slice5_reports.sql` | Private S3 `diagnostic_reports` metadata, magic-byte/SHA-256 verification status, soft-retraction |
| `20261225231500_namma_arogya_slice6_doctor_mfa.sql` | Doctor TOTP MFA (`AAL2`) factors + scrypt recovery codes |
| `20261226001500_namma_arogya_v2_booking.sql` | Participating clinic directory & patient self-service `appointments` |
| `20261226003000_namma_arogya_v2_facility_owner.sql` | Clinic/Hospital Owner registration, facility license uniqueness, role-isolated staff memberships |
| `20261226004500_namma_arogya_v2_nurse_portal.sql` | Clinic-scoped `nurse_care_tasks` and append-only `patient_vitals_logs` |
| `20261226011500_namma_arogya_v2_pharmacy_portal.sql` | Append-only `prescription_dispense_logs` with patient read-only RLS |
| `20261226213000_namma_arogya_v2_receptionist_portal.sql` | IST daily sequential clinic queue tokens (`Q-001`, `Q-002`, ...) & walk-in / check-in state |
| `20261226214500_namma_arogya_v2_lab_portal.sql` | Clinic-scoped `lab_diagnostic_orders` & verified S3 diagnostic report attachment |
| `20261226221500_namma_arogya_v2_clinic_billing.sql` | `clinic_bills`, append-only `clinic_bill_items`, integer INR paise GST totals & invoice lock triggers |

---

## Security & Schema Invariants

1. **Row Level Security Everywhere:** Every `public.*` table enables RLS (`ENABLE ROW LEVEL SECURITY`) with least-privilege policies using `(select auth.uid())`.
2. **Hardened Trigger Functions:** All helper/trigger functions live in the `private` schema and pin `SET search_path = ''`.
3. **Database-Layer Immutability:** Finalized encounters, prescriptions, vitals, dispense logs, bill line items, and forensic `audit_logs` / `security_events` reject post-finalization mutations with `SQLSTATE 55000`.
4. **Immutable Applied Files & LF Line Endings:** Never edit an already-applied migration (`checksum_mismatch`). `.gitattributes` and GitHub Actions CI enforce pure LF (`\n`) across all `migrations/*.sql` files.
5. **Static SQL Guardrail:** [`backend/src/auditSqlSchema.test.ts`](../backend/src/auditSqlSchema.test.ts) parses all `migrations/*.sql` files on every `npm test` run to catch `audit_logs` / `security_events` column drift or untyped `$n` parameter casts (`42P08`) before deployment.

---

## Amplify Gen 3 Database CLI Reference

```powershell
# Local stack migration workflow
aws amplifygen3 local migration create --description "describe_change"
aws amplifygen3 local migration apply

# Inspect cloud migration status (preview or production in ap-south-1)
aws amplifygen3 migration list --env preview --profile namma-arogya-aws --region ap-south-1
aws amplifygen3 migration list --env production --profile namma-arogya-aws --region ap-south-1

# Run RLS & security lint against a deployed environment
aws amplifygen3 db lint --env preview --profile namma-arogya-aws --region ap-south-1
```
