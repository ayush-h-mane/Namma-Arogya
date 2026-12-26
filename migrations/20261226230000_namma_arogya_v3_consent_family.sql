-- Namma Arogya V3 (Module A): Extended Patient Profile, Family Linking, Consultation Write-Consent OTP,
-- Emergency Override Logs & User Notifications on AWS Amplify Gen 3 Managed PostgreSQL 17

-- 1. Extend public.patients with emergency & medical summary metadata (zero Aadhaar preserved)
alter table public.patients
  add column if not exists blood_group varchar(8) null
    check (blood_group is null or blood_group in ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')),
  add column if not exists emergency_contact_name varchar(150) null,
  add column if not exists emergency_contact_phone varchar(20) null,
  add column if not exists known_allergies_summary text null;

-- 2. Family / Dependent Patient Links (`public.patient_family_links`)
create table if not exists public.patient_family_links (
  id                    uuid primary key default gen_random_uuid(),
  primary_patient_id    uuid not null references public.patients(id) on delete restrict,
  dependent_patient_id  uuid not null references public.patients(id) on delete restrict,
  relationship          varchar(32) not null
    check (relationship in ('child', 'parent', 'spouse', 'guardian', 'other')),
  can_view_records      boolean not null default true,
  can_approve_emergency boolean not null default true,
  status                varchar(16) not null default 'active'
    check (status in ('active', 'revoked')),
  created_at            timestamptz not null default now(),
  revoked_at            timestamptz null,
  constraint chk_family_distinct_patients check (primary_patient_id <> dependent_patient_id)
);

create unique index if not exists uq_patient_family_links_active
  on public.patient_family_links (primary_patient_id, dependent_patient_id)
  where status = 'active';

create index if not exists ix_patient_family_links_dependent
  on public.patient_family_links (dependent_patient_id, status);

alter table public.patient_family_links enable row level security;
revoke all on table public.patient_family_links from public, anon, authenticated;
grant select on table public.patient_family_links to authenticated;

create policy "patient_family_links_select_own" on public.patient_family_links
  for select
  to authenticated
  using (
    primary_patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
    or dependent_patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

-- 3. Consultation Write-Consent OTPs (`public.patient_write_consent_otps`)
-- Patient sees `otp_code_preview` in their authenticated Patient Portal; doctor only receives verification result.
create table if not exists public.patient_write_consent_otps (
  id               uuid primary key default gen_random_uuid(),
  patient_id       uuid not null references public.patients(id) on delete restrict,
  clinic_id        uuid not null references public.clinics(id) on delete restrict,
  doctor_user_id   text not null references auth."user"(id) on delete restrict,
  otp_code_preview varchar(6) not null,
  otp_hash         text not null,
  purpose          varchar(48) not null default 'consultation_write',
  status           varchar(16) not null default 'pending'
    check (status in ('pending', 'verified', 'expired', 'revoked')),
  attempts         smallint not null default 0 check (attempts >= 0),
  expires_at       timestamptz not null,
  verified_at      timestamptz null,
  session_expires_at timestamptz null,
  created_at       timestamptz not null default now()
);

create index if not exists ix_write_consent_otps_patient_status
  on public.patient_write_consent_otps (patient_id, status, created_at desc);

create index if not exists ix_write_consent_otps_doctor_session
  on public.patient_write_consent_otps (patient_id, clinic_id, doctor_user_id, status, session_expires_at desc);

alter table public.patient_write_consent_otps enable row level security;
revoke all on table public.patient_write_consent_otps from public, anon, authenticated;
grant select on table public.patient_write_consent_otps to authenticated;

create policy "patient_write_consent_otps_select_own" on public.patient_write_consent_otps
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

-- 4. Immutable Emergency Override Logs (`public.emergency_override_logs`)
create table if not exists public.emergency_override_logs (
  id                 uuid primary key default gen_random_uuid(),
  patient_id         uuid not null references public.patients(id) on delete restrict,
  clinic_id          uuid not null references public.clinics(id) on delete restrict,
  doctor_user_id     text not null references auth."user"(id) on delete restrict,
  clinical_urgency   varchar(32) not null
    check (clinical_urgency in ('unconscious', 'life_threatening', 'trauma', 'other_emergency')),
  override_reason    text not null,
  session_expires_at timestamptz not null,
  created_at         timestamptz not null default now()
);

create index if not exists ix_emergency_override_patient_created
  on public.emergency_override_logs (patient_id, created_at desc);

create index if not exists ix_emergency_override_session
  on public.emergency_override_logs (patient_id, clinic_id, doctor_user_id, session_expires_at desc);

alter table public.emergency_override_logs enable row level security;
revoke all on table public.emergency_override_logs from public, anon, authenticated;
grant select on table public.emergency_override_logs to authenticated;

create policy "emergency_override_logs_select_patient" on public.emergency_override_logs
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

create trigger trg_emergency_override_logs_immutable
  before update or delete on public.emergency_override_logs
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();

-- 5. User Notifications (`public.user_notifications`)
create table if not exists public.user_notifications (
  id                uuid primary key default gen_random_uuid(),
  recipient_user_id text not null references auth."user"(id) on delete restrict,
  category          varchar(40) not null
    check (category in (
      'consent_otp',
      'emergency_override',
      'lab_report',
      'referral',
      'nurse_escalation',
      'appointment',
      'billing',
      'system'
    )),
  title             varchar(160) not null,
  message           text not null,
  reference_type    varchar(48) null,
  reference_id      uuid null,
  is_read           boolean not null default false,
  read_at           timestamptz null,
  created_at        timestamptz not null default now()
);

create index if not exists ix_user_notifications_recipient_created
  on public.user_notifications (recipient_user_id, is_read, created_at desc);

alter table public.user_notifications enable row level security;
revoke all on table public.user_notifications from public, anon, authenticated;
grant select on table public.user_notifications to authenticated;

create policy "user_notifications_select_own" on public.user_notifications
  for select
  to authenticated
  using ((select auth.uid()) = recipient_user_id);
