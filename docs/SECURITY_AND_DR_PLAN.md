# Namma Arogya — Security Architecture, Compliance Controls & Data Recovery Plan

**AWS Project:** `729077033117` | **Selected Region:** `ap-south-1` | **Platform:** AWS Amplify Gen 3 + PostgreSQL 17  
**Plan State Baseline:** AWS Free Plan (`Sign up for AWS (new)`) — single-region operation (`ap-south-1`).

---

## Release evidence

**Synthetic data only.** The controls below describe the intended configuration. A release owner should attach dated evidence for the target environment and revision before approving real patient data. Keep secrets and patient details out of that evidence.

| Check | Evidence required | Status in this repository |
|---|---|---|
| HTTP smoke | Record the 18 results from `backend/scripts/verify-pre-phi-gates.mjs` with the tested URL and revision. A 401 on MFA status only demonstrates rejection of anonymous access. | Script available. No current deployment result asserted. |
| MFA enforcement | Verify both `ENFORCE_DOCTOR_MFA` and `ENFORCE_PRIVILEGED_MFA` in the target environment. With synthetic identities, demonstrate denial before step-up, success after verification and denial again after expiry or revocation. | Unverified |
| Backup and recovery | Record a successful backup and an isolated restore. Verify schema, record integrity, decryption and report retrieval. Record actual recovery point and elapsed recovery time against the objectives below. A restore-window listing alone cannot establish recoverability. | Unverified |
| Privacy readiness | Record accountable privacy and legal review of consent, retention, access, deletion, breach handling and applicable DPDP requirements. | Unverified |

## 1. Defense-in-Depth Control Summary

| Security Domain | Implemented Control | AWS Service Plan Compatibility |
|---|---|---|
| **Edge Firewall / WAF** | Amplify Gen 3 Managed WAF (`Secured by default`): L3/L4 DDoS protection, `AWSManagedRulesKnownBadInputsRuleSet`, `AWSManagedRulesAmazonIpReputationList`, `AWSManagedRulesCommonRuleSet`, credential header hashing, query-string redaction, 100% CloudWatch firewall logging. Ready-to-attach SQLi + 2,000 req/5min flood rules in `infrastructure/security/waf-custom-rules.json`. | Managed WAF: **Free & Active**; Custom Web ACL (`CLOUDFRONT`, `us-east-1`): requires Paid Plan (Amplify Pro+). |
| **Application Firewall, IDS & IPS** | `backend/src/securityShield.ts` inspects API request methods, sizes (`>256 KB` rejected), decoded URIs, query strings, and JSON payloads for SQLi, XSS, path traversal, SSRF (`169.254.169.254`), command injection, and JNDI exploits. Tracks 15-minute behavioral anomaly scores (failed logins, role-enumeration sweeps) and automatically quarantines abusive IPs (`403 IPS_INTRUSION_BLOCKED` + `Retry-After`) while persisting zero-PHI rows to `public.security_events`. | Runs natively in application server (`Free / Active`). GuardDuty & AWS Network Firewall require paid/advanced plan activation. |
| **IAM (Least Privilege)** | Scoped Amplify Gen 3 execution mode (`Permissions: Scoped`); S3 HTTPS/encryption bucket policy (`infrastructure/security/s3-prod-bucket-policy.json`); scoped `AWS Backup` S3 role (`infrastructure/security/aws-backup-role-trust.json` + `aws-backup-role-policy.json`) validated with `aws accessanalyzer validate-policy`. Zero hardcoded AWS keys in codebase. | **Supported on Free Plan** (`validate-policy` & IAM roles). |
| **RBAC (10-Role Isolation)** | Declarative RBAC policy matrix (`backend/src/rbac.ts`) across all 10 isolated portals (`patient`, `doctor`, `owner`, `nurse`, `pharmacist`, `receptionist`, `lab_technician`, `manager`, `insurer`, `platform_admin`) + PostgreSQL 17 Row-Level Security (`RLS`) on 48 tables + server-side portal mismatch blocking (`403 PORTAL_ROLE_MISMATCH`). Viewable live in Platform Admin → `RBAC Matrix`. | Enforced in backend + PostgreSQL 17 RLS (`Free / Active`). |
| **Multi-Factor Auth (MFA)** | RFC 6238 TOTP MFA (`AAL2`) + 8 salted `scrypt` one-time recovery codes + session-cookie-bound `doctor_mfa_sessions` and `privileged_mfa_sessions`. Controlled via `ENFORCE_DOCTOR_MFA=true` and `ENFORCE_PRIVILEGED_MFA=true` secrets. | Implementation available. Deployment enforcement requires evidence. |
| **Sensitive Data Encryption & Access Control** | **At Rest:** AES-256-GCM HKDF-SHA256 application-layer field encryption (`backend/src/fieldCrypto.ts`) for `private_clinical_notes`, `emergency_contact_phone`, and `known_allergies_summary`; S3 Bucket `namma-arogya-reports-prod-729077033117-ap-south-1-an` enforces SSE-AES256, `BucketKeyEnabled`, `BlockPublicAcls/Policy`, and TLS-only bucket policy; presigned URLs (short TTL) + magic-byte + SHA-256 validation. **In Transit:** TLS 1.2+ HSTS (`max-age=63072000; preload`), strict `Cache-Control: no-store, private`, and strict Zero-PHI browser memory (zero `localStorage`/`sessionStorage`/`indexedDB`). | **Free / Active** (optional `$1/mo` KMS CMK supported). |
| **SIEM & Telemetry** | Real-time zero-PHI structured JSON alerts (`siem_security_alert`) → `public.security_events` + Platform Admin **SIEM & IDS/IPS** dashboard (`/platform` → mark events resolved, inspect metrics, unblock quarantined IPs) + AWS CloudWatch 100% access/WAF/DB log groups, Metric Filters, Alarms, and SNS security notifications (`infrastructure/security/provision-aws-security.ps1`). | CloudWatch Logs, Metric Filters, Alarms, SNS, CloudTrail: **Free Plan Supported**. |
| **Backups & Data Recovery (DR)** | Planned controls include PostgreSQL point-in-time recovery, report object versioning and independent backups. | Verify retention, successful backups and restore results separately. |

---

## 2. Recovery Objectives (RPO & RTO)

These targets are planning assumptions. Record measured results during each drill.

- **Recovery Point Objective (RPO):**
  - **Managed PostgreSQL 17:** Continuous PITR inside the configured `backup_retention_days` window (`<= 5 minutes` RPO; recommended `7` days on production).
  - **Private reports** — Verify recoverable versions and backup frequency during the drill.
- **Recovery Time Objective (RTO):**
  - **Database PITR Restore + App Re-bind:** `<= 30 minutes` using Amplify Gen 3 PITR branch restore.
  - **Web / API Code Rollback:** `<= 5 minutes` via `aws amplifygen3 rollback -e production`.

---

## 3. Data Recovery Procedures (Runbook)

### Scenario A: PostgreSQL 17 Accidental Deletion / Bad Migration / Corruption (PITR)
1. **Inspect restore window** in selected Region (`ap-south-1`):
   ```powershell
   & "C:\Users\admin\AppData\Local\Programs\Amazon\AWSCLIV2\aws.exe" amplifygen3 backend restore-window -e production --profile namma-arogya-aws --region ap-south-1
   ```
2. **Restore to a new branch at a timestamp just before the incident:**
   ```powershell
   & "C:\Users\admin\AppData\Local\Programs\Amazon\AWSCLIV2\aws.exe" amplifygen3 backend restore -e production --to-timestamp "<ISO-8601-UTC>" --new-branch-name "recovery-prod-$(Get-Date -Format yyyyMMdd-HHmm)" --profile namma-arogya-aws --region ap-south-1
   ```
3. **Verify row counts & integrity** with `aws amplifygen3 db inspect table-stats --branch-arn <RECOVERY_ARN>` and verify application queries cleanly before promoting/swapping.

### Scenario B: S3 Diagnostic Report Accidental Overwrite / Deletion
1. List object versions for the affected report key (`clinical-reports/<clinicId>/<reportId>`):
   ```powershell
   & "C:\Users\admin\AppData\Local\Programs\Amazon\AWSCLIV2\aws.exe" s3api list-object-versions --bucket namma-arogya-reports-prod-729077033117-ap-south-1-an --prefix "<key>" --profile namma-arogya-aws --region ap-south-1
   ```
2. Delete the accidental delete-marker (or restore the prior `VersionId`) and cross-check the SHA-256 checksum stored in `public.diagnostic_reports.sha256_hex`.

### Scenario C: Encryption Key Compromise (`MFA_ENCRYPTION_KEY` / `DATA_ENCRYPTION_KEY`)
1. Immediately rotate the secret (`aws amplifygen3 var set DATA_ENCRYPTION_KEY --secret -e production`).
2. Re-encrypt active ciphertexts and trigger `POST /api/v1/auth/logout-all` across privileged sessions to invalidate all cookies and force fresh TOTP `AAL2` elevation.
3. Inspect `public.audit_logs` and CloudTrail management events for unauthorized reads during the exposure window.

### Scenario D: Compromised Application Release
1. Execute immediate Amplify Gen 3 hosting rollback (`aws amplifygen3 rollback -e production --profile namma-arogya-aws --region ap-south-1`). Note: database schema does not roll back automatically; pair with Scenario A if a migration caused data issues.

### Quarterly Disaster Recovery Verification Drill
1. Identify a recent successful backup, its timestamp and the encrypted storage location. Confirm the approved recovery environment has the required keys.
2. Perform a dry-run PITR branch restore into a non-production `preview` branch, run schema/integrity checks, verify `GET /api/v1/health/ready` (`200`), and delete the drill branch immediately afterward to avoid ongoing BCU charges.
