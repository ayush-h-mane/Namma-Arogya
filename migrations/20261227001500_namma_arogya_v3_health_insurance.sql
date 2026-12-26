-- Namma Arogya V3 (Module F): Health Insurance Loop (10th Portal — `insurer`)
-- Connects Patient Portal <-> Doctor Portal <-> IRDAI Health Insurer Portal (PostgreSQL 17, RLS everywhere)

-- 1. Extend user_notifications categories to include 'insurance' alerts
alter table public.user_notifications
  drop constraint if exists user_notifications_category_check;

alter table public.user_notifications
  add constraint user_notifications_category_check
  check (category in (
    'consent_otp',
    'emergency_override',
    'lab_report',
    'referral',
    'nurse_escalation',
    'appointment',
    'billing',
    'system',
    'insurance'
  ));

-- 2. Health Insurance Underwriter Profiles (`public.insurer_profiles`, 10th isolated portal)
create table if not exists public.insurer_profiles (
  user_id                  text primary key references auth."user"(id) on delete restrict,
  company_name             varchar(160) not null,
  underwriter_full_name    varchar(150) not null,
  irdai_registration_number varchar(80) not null,
  contact_phone            varchar(24) not null default '',
  verification_status      varchar(24) not null default 'verified'
    check (verification_status in ('pending', 'verified', 'suspended')),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

create unique index if not exists uq_insurer_irdai_ci
  on public.insurer_profiles (lower(irdai_registration_number));

alter table public.insurer_profiles enable row level security;
revoke all on table public.insurer_profiles from public, anon, authenticated;
grant select on table public.insurer_profiles to authenticated;

create policy "insurer_profiles_select_own" on public.insurer_profiles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 3. Immutable Doctor Condition / Fracture Resolution Certifications (`public.patient_condition_resolutions`)
-- Preserves immutable medical_dental_history_entries while allowing doctors to certify recovery/healing.
create table if not exists public.patient_condition_resolutions (
  id                         uuid primary key default gen_random_uuid(),
  history_entry_id           uuid not null unique references public.medical_dental_history_entries(id) on delete restrict,
  patient_id                 uuid not null references public.patients(id) on delete restrict,
  resolved_by_clinic_id      uuid not null references public.clinics(id) on delete restrict,
  resolved_by_doctor_user_id text not null references public.doctor_profiles(user_id) on delete restrict,
  resolution_status          varchar(24) not null
    check (resolution_status in ('resolved', 'healed', 'in_remission')),
  clinical_verification_notes text not null,
  resolved_at                timestamptz not null default now()
);

create index if not exists ix_patient_condition_resolutions_patient
  on public.patient_condition_resolutions (patient_id, resolved_at desc);

alter table public.patient_condition_resolutions enable row level security;
revoke all on table public.patient_condition_resolutions from public, anon, authenticated;
grant select on table public.patient_condition_resolutions to authenticated;

create policy "patient_condition_resolutions_select_patient" on public.patient_condition_resolutions
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

create trigger trg_patient_condition_resolutions_immutable
  before update or delete on public.patient_condition_resolutions
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();

-- 4. Immutable Doctor Clinical Clearance Certificates (`public.insurance_clearance_certificates`)
create table if not exists public.insurance_clearance_certificates (
  id                         uuid primary key default gen_random_uuid(),
  certificate_number         varchar(48) not null unique,
  patient_id                 uuid not null references public.patients(id) on delete restrict,
  clinic_id                  uuid not null references public.clinics(id) on delete restrict,
  doctor_user_id             text not null references public.doctor_profiles(user_id) on delete restrict,
  clearance_status           varchar(40) not null
    check (clearance_status in (
      'cleared_no_active_conditions',
      'active_conditions_disclosed',
      'conditional_review_required'
    )),
  unresolved_conditions_count integer not null default 0 check (unresolved_conditions_count >= 0),
  clinical_remarks           text not null,
  valid_until                timestamptz not null,
  issued_at                  timestamptz not null default now()
);

create index if not exists ix_insurance_clearance_patient_issued
  on public.insurance_clearance_certificates (patient_id, issued_at desc);

alter table public.insurance_clearance_certificates enable row level security;
revoke all on table public.insurance_clearance_certificates from public, anon, authenticated;
grant select on table public.insurance_clearance_certificates to authenticated;

create policy "insurance_clearance_select_patient" on public.insurance_clearance_certificates
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

create trigger trg_insurance_clearance_immutable
  before update or delete on public.insurance_clearance_certificates
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();

-- 5. Insurer Policy Catalog Plans (`public.insurance_policy_catalog`, purchase-ready foundation)
create table if not exists public.insurance_policy_catalog (
  id                              uuid primary key default gen_random_uuid(),
  insurer_user_id                 text not null references public.insurer_profiles(user_id) on delete restrict,
  plan_code                       varchar(48) not null unique,
  plan_name                       varchar(160) not null,
  sum_insured_paise               bigint not null check (sum_insured_paise > 0),
  base_annual_premium_paise       integer not null check (base_annual_premium_paise > 0),
  waiting_period_days             integer not null default 30 check (waiting_period_days >= 0),
  requires_zero_active_conditions boolean not null default true,
  status                          varchar(20) not null default 'active'
    check (status in ('active', 'archived')),
  created_at                      timestamptz not null default now(),
  updated_at                      timestamptz not null default now()
);

create index if not exists ix_insurance_catalog_insurer
  on public.insurance_policy_catalog (insurer_user_id, status);

alter table public.insurance_policy_catalog enable row level security;
revoke all on table public.insurance_policy_catalog from public, anon, authenticated;
grant select on table public.insurance_policy_catalog to authenticated;

create policy "insurance_policy_catalog_select_active" on public.insurance_policy_catalog
  for select
  to authenticated
  using (status = 'active' or insurer_user_id = (select auth.uid()));

-- 6. Consented Health Insurance Underwriting Loop (`public.insurance_underwriting_requests`)
create table if not exists public.insurance_underwriting_requests (
  id                           uuid primary key default gen_random_uuid(),
  patient_id                   uuid not null references public.patients(id) on delete restrict,
  insurer_user_id              text not null references public.insurer_profiles(user_id) on delete restrict,
  plan_id                      uuid null references public.insurance_policy_catalog(id) on delete restrict,
  clearance_certificate_id     uuid null references public.insurance_clearance_certificates(id) on delete restrict,
  patient_consent_granted      boolean not null default true,
  consent_granted_at           timestamptz not null default now(),
  consent_revoked_at           timestamptz null,
  status                       varchar(40) not null default 'pending_doctor_clearance'
    check (status in (
      'pending_doctor_clearance',
      'pending_insurer_review',
      'eligible',
      'eligible_with_waiting_period',
      'deferred_active_condition',
      'declined',
      'consent_revoked'
    )),
  underwriter_notes            text not null default '',
  quoted_annual_premium_paise  integer null
    check (quoted_annual_premium_paise is null or quoted_annual_premium_paise >= 0),
  decided_at                   timestamptz null,
  created_at                   timestamptz not null default now(),
  updated_at                   timestamptz not null default now()
);

create index if not exists ix_underwriting_requests_patient
  on public.insurance_underwriting_requests (patient_id, created_at desc);

create index if not exists ix_underwriting_requests_insurer
  on public.insurance_underwriting_requests (insurer_user_id, patient_consent_granted, status, created_at desc);

alter table public.insurance_underwriting_requests enable row level security;
revoke all on table public.insurance_underwriting_requests from public, anon, authenticated;
grant select on table public.insurance_underwriting_requests to authenticated;

create policy "underwriting_requests_select_patient" on public.insurance_underwriting_requests
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

-- 7. Purchase-Ready Patient Health Insurance Policies (`public.patient_insurance_policies`)
create or replace function private.fn_namma_arogya_lock_insurance_policy()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'patient_insurance_policies cannot be deleted' using errcode = '55000';
  end if;
  if new.id is distinct from old.id
     or new.policy_number is distinct from old.policy_number
     or new.patient_id is distinct from old.patient_id
     or new.insurer_user_id is distinct from old.insurer_user_id
     or new.clearance_certificate_id is distinct from old.clearance_certificate_id then
    raise exception 'patient_insurance_policies identity and clearance link are immutable' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke all on function private.fn_namma_arogya_lock_insurance_policy() from public, anon, authenticated;

create table if not exists public.patient_insurance_policies (
  id                      uuid primary key default gen_random_uuid(),
  policy_number           varchar(48) not null unique,
  patient_id              uuid not null references public.patients(id) on delete restrict,
  insurer_user_id         text not null references public.insurer_profiles(user_id) on delete restrict,
  plan_id                 uuid not null references public.insurance_policy_catalog(id) on delete restrict,
  underwriting_request_id uuid not null references public.insurance_underwriting_requests(id) on delete restrict,
  clearance_certificate_id uuid not null references public.insurance_clearance_certificates(id) on delete restrict,
  annual_premium_paise    integer not null check (annual_premium_paise > 0),
  sum_insured_paise       bigint not null check (sum_insured_paise > 0),
  status                  varchar(24) not null default 'quoted'
    check (status in ('quoted', 'active', 'lapsed', 'cancelled')),
  effective_from          date null,
  effective_until         date null,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create index if not exists ix_patient_insurance_policies_patient
  on public.patient_insurance_policies (patient_id, created_at desc);

alter table public.patient_insurance_policies enable row level security;
revoke all on table public.patient_insurance_policies from public, anon, authenticated;
grant select on table public.patient_insurance_policies to authenticated;

create policy "patient_insurance_policies_select_own" on public.patient_insurance_policies
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

create trigger trg_patient_insurance_policies_lock
  before update or delete on public.patient_insurance_policies
  for each row
  execute function private.fn_namma_arogya_lock_insurance_policy();
