/**
 * Operator CLI script (OD-06) to provision synthetic participating clinics and a verified
 * multi-clinic doctor on an AWS Amplify Gen 3 environment (`preview` by default).
 *
 * Refuses `production` unless `--allow-production` is explicitly passed.
 * Requires `AWS_REGION`, `AMPLIFY_BACKEND_URL`, and `AMPLIFY_BACKEND_BRANCH_ARN` (from
 * `aws amplifygen3 deployment get --app namma-arogya --env preview --output json`) plus
 * `SYNTHETIC_DOCTOR_PASSWORD` in the environment (never committed!).
 */

import { createServerAdmin } from "@aws-amplifygen3/auth-js/server";
import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

const args = new Set(process.argv.slice(2));
const backendUrl = (process.env.AMPLIFY_BACKEND_URL ?? "").replace(/\/+$/, "");
const branchArn = process.env.AMPLIFY_BACKEND_BRANCH_ARN ?? "";
const doctorPassword = process.env.SYNTHETIC_DOCTOR_PASSWORD ?? "";
const doctorEmail = (
  process.env.SYNTHETIC_DOCTOR_EMAIL ?? "dr.vikram.synthetic@nammaarogya.example.com"
).toLowerCase();

if (
  !backendUrl ||
  !branchArn ||
  !process.env.AMPLIFY_DATABASE_HOST ||
  !process.env.AMPLIFY_DATABASE_PORT ||
  !process.env.AMPLIFY_DATABASE_NAME
) {
  console.error(
    "Missing Amplify backend env vars: AMPLIFY_BACKEND_URL, AMPLIFY_BACKEND_BRANCH_ARN, AMPLIFY_DATABASE_HOST, AMPLIFY_DATABASE_PORT, AMPLIFY_DATABASE_NAME.",
  );
  process.exit(1);
}
if (branchArn.includes("/environment/production/") && !args.has("--allow-production")) {
  console.error("Refusing to seed synthetic doctor into production without --allow-production.");
  process.exit(1);
}
if (doctorPassword.length < 12) {
  console.error("Set SYNTHETIC_DOCTOR_PASSWORD (>= 12 characters) in the environment.");
  process.exit(1);
}

const admin = createServerAdmin({ baseUrl: `${backendUrl}/auth` });

// 1. Find or create verified synthetic doctor auth user
let userId = "";
const listed = await admin.listUsers({ search: { field: "email", value: doctorEmail } });
const existingUser = listed.data?.users.find((u) => u.email?.toLowerCase() === doctorEmail);
if (existingUser) {
  userId = existingUser.id;
  await admin.setUserPassword({ userId, newPassword: doctorPassword });
} else {
  const created = await admin.createUser({
    email: doctorEmail,
    password: doctorPassword,
    name: "Dr. Vikram Rao (Synthetic)",
  });
  if (created.error || !created.data?.user?.id) {
    console.error("Failed to provision synthetic doctor auth user:", created.error);
    process.exit(1);
  }
  userId = created.data.user.id;
}

// 2. Provision two synthetic clinics, verified doctor_profile, and active multi-clinic memberships
const connector = createDatabaseConnector({ branchArn });
const pool = new pg.Pool(await connector.pgConfig());
try {
  await pool.query("BEGIN");
  const c1 = await pool.query(
    `
    INSERT INTO public.clinics (slug, clinic_code, name, city, state, status)
    VALUES ('indiranagar-general', 'NA-IND-01', 'Indiranagar General Clinic (Synthetic)', 'Bengaluru', 'Karnataka', 'active')
    ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, status = 'active'
    RETURNING id, slug, name
    `,
  );
  const c2 = await pool.query(
    `
    INSERT INTO public.clinics (slug, clinic_code, name, city, state, status)
    VALUES ('jayanagar-dental', 'NA-JAY-02', 'Jayanagar Dental & Health Studio (Synthetic)', 'Bengaluru', 'Karnataka', 'active')
    ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, status = 'active'
    RETURNING id, slug, name
    `,
  );

  await pool.query(
    `
    INSERT INTO public.doctor_profiles (
      user_id, full_name, registration_number, discipline, specialty, verification_status, verified_at
    ) VALUES (
      $1, 'Dr. Vikram Rao (Synthetic)', 'KMC-SYNTH-2026-001', 'medical', 'General Medicine', 'verified', now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      verification_status = 'verified',
      verified_at = now(),
      updated_at = now()
    `,
    [userId],
  );

  for (const clinic of [c1.rows[0], c2.rows[0]]) {
    await pool.query(
      `
      INSERT INTO public.clinic_memberships (clinic_id, user_id, role_code, status)
      VALUES ($1, $2, 'doctor', 'active')
      ON CONFLICT (clinic_id, user_id) DO UPDATE SET role_code = 'doctor', status = 'active', revoked_at = NULL
      `,
      [clinic.id, userId],
    );
  }

  await pool.query(
    `
    INSERT INTO public.audit_logs (
      request_contour, actor_user_id, action, resource_type, outcome, request_id, metadata_json
    ) VALUES (
      'platform_admin', $1, 'operator.doctor.provision_synthetic', 'doctor_profile', 'success', 'cli-seed',
      '{"clinics_count": 2, "discipline": "medical"}'::jsonb
    )
    `,
    [userId],
  );

  await pool.query("COMMIT");
  console.log(
    JSON.stringify(
      {
        ok: true,
        doctor_email: doctorEmail,
        doctor_user_id: userId,
        clinics: [c1.rows[0], c2.rows[0]],
      },
      null,
      2,
    ),
  );
} catch (err) {
  await pool.query("ROLLBACK").catch(() => undefined);
  console.error("Provisioning failed:", err);
  process.exit(1);
} finally {
  await pool.end();
}
