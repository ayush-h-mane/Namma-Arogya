-- Namma Arogya V1 Slice 3: Audited Patient Access Grants & Cross-Provider Longitudinal Read Boundary
-- Additive migration on top of Slice 1 & Slice 2 (PostgreSQL 17, RLS enabled, indexed FKs)

-- 1. Time-boxed, revocable cross-provider patient access grants (`public.patient_access_grants`)
-- Structural guarantees:
-- - Every doctor longitudinal read must hold an active, unrevoked, unexpired grant row bound to
--   both the verified doctor and the doctor's active clinic membership (composite FK).
-- - Patients can inspect and revoke active grants from their Patient Portal (`GET /api/v1/portal/access-logs`).
create table public.patient_access_grants (
  id             uuid primary key default gen_random_uuid(),
  patient_id     uuid not null references public.patients(id) on delete restrict,
  clinic_id      uuid not null references public.clinics(id) on delete restrict,
  doctor_user_id text not null references public.doctor_profiles(user_id) on delete restrict,
  grant_source   varchar(32) not null default 'exact_patient_id_lookup'
    check (grant_source in ('exact_patient_id_lookup', 'patient_share_pin', 'active_appointment')),
  granted_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  revoked_at     timestamptz null,
  revoked_by     text null,
  request_id     varchar(64) not null default '',
  constraint fk_patient_grant_clinic_membership
    foreign key (clinic_id, doctor_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict,
  constraint chk_patient_grant_expiry check (expires_at > granted_at)
);

create index ix_patient_access_grants_patient_active
  on public.patient_access_grants (patient_id, expires_at desc);
create index ix_patient_access_grants_doctor_clinic_patient
  on public.patient_access_grants (doctor_user_id, clinic_id, patient_id, expires_at desc);
create index ix_patient_access_grants_clinic_id
  on public.patient_access_grants (clinic_id);

alter table public.patient_access_grants enable row level security;
revoke all on table public.patient_access_grants from public, anon, authenticated;

-- Read-only self/doctor Data API policy; all creations and revocations execute via audited /api/v1/*
grant select on table public.patient_access_grants to authenticated;

create policy "patient_access_grants_select_participant" on public.patient_access_grants
  for select
  to authenticated
  using (
    doctor_user_id = (select auth.uid())
    or patient_id in (
      select p.id
      from public.patients p
      where p.user_id = (select auth.uid())
    )
  );
