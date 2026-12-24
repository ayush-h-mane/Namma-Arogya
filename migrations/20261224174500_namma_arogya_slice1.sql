-- Namma Arogya V1 Slice 1: Immutable Audit Foundation & Patient Identity on AWS Amplify Gen 3
-- Managed PostgreSQL 17 (`auth."user"` text IDs, Row Level Security, zero Aadhaar columns)

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- 1. Hardened PostgreSQL immutability trigger functions (`SET search_path = ''`)
create or replace function private.fn_namma_arogya_block_immutable_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Rows in % are immutable and cannot be updated or deleted', tg_table_name
    using errcode = '55000';
end;
$$;

create or replace function private.fn_namma_arogya_lock_patient_identity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'patients.id is immutable' using errcode = '55000';
  end if;
  if new.user_id is distinct from old.user_id then
    raise exception 'patients.user_id is immutable' using errcode = '55000';
  end if;
  if new.namma_arogya_id is distinct from old.namma_arogya_id then
    raise exception 'patients.namma_arogya_id is immutable' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke all on function private.fn_namma_arogya_block_immutable_mutation() from public, anon, authenticated;
revoke all on function private.fn_namma_arogya_lock_patient_identity() from public, anon, authenticated;

-- 2. Immutable forensic audit log (`public.audit_logs`, zero Data API grants)
create table public.audit_logs (
  id              uuid primary key default gen_random_uuid(),
  occurred_at     timestamptz not null default now(),
  request_contour varchar(32) not null
    check (request_contour in (
      'auth_discovery',
      'tenant_staff',
      'patient_portal',
      'platform_admin',
      'break_glass',
      'background_worker'
    )),
  actor_user_id   text null,
  clinic_id       uuid null,
  patient_id      uuid null,
  action          varchar(80) not null,
  resource_type   varchar(60) not null,
  resource_id     uuid null,
  outcome         varchar(24) not null check (outcome in ('success', 'denied', 'failure')),
  request_id      varchar(64) not null default '',
  client_ip       varchar(64) null,
  metadata_json   jsonb not null default '{}'::jsonb
);

create index ix_audit_logs_occurred_at on public.audit_logs (occurred_at desc);
create index ix_audit_logs_actor_occurred on public.audit_logs (actor_user_id, occurred_at desc);
create index ix_audit_logs_patient_occurred on public.audit_logs (patient_id, occurred_at desc);
create index ix_audit_logs_clinic_occurred on public.audit_logs (clinic_id, occurred_at desc);

alter table public.audit_logs enable row level security;
revoke all on table public.audit_logs from public, anon, authenticated;

create trigger trg_audit_logs_immutable
  before update or delete on public.audit_logs
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();

-- 3. Security telemetry events (`public.security_events`, zero Data API grants)
create table public.security_events (
  id            uuid primary key default gen_random_uuid(),
  occurred_at   timestamptz not null default now(),
  event_type    varchar(64) not null,
  severity      varchar(16) not null check (severity in ('low', 'medium', 'high', 'critical')),
  actor_user_id text null,
  clinic_id     uuid null,
  client_ip     varchar(64) null,
  request_id    varchar(64) not null default '',
  details_json  jsonb not null default '{}'::jsonb,
  resolved_at   timestamptz null,
  resolved_by   text null
);

create index ix_security_events_occurred_at on public.security_events (occurred_at desc);
create index ix_security_events_type_occurred on public.security_events (event_type, occurred_at desc);

alter table public.security_events enable row level security;
revoke all on table public.security_events from public, anon, authenticated;

-- 4. Global patient identity (`public.patients`, ZERO Aadhaar columns, non-unique contact_number)
create table public.patients (
  id                uuid primary key default gen_random_uuid(),
  user_id           text not null unique references auth."user"(id) on delete restrict,
  namma_arogya_id   varchar(20) not null unique
    check (namma_arogya_id ~ '^NA-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]$'),
  full_name         varchar(150) not null,
  contact_number    varchar(20) not null,
  permanent_address text not null,
  preferred_locale  varchar(5) not null default 'en' check (preferred_locale in ('en', 'kn')),
  status            varchar(20) not null default 'active' check (status in ('active', 'inactive')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index ix_patients_user_id on public.patients (user_id);

alter table public.patients enable row level security;
revoke all on table public.patients from public, anon, authenticated;

-- Read-only self-scoped Data API grant; all registrations & profile writes run via audited /api/v1/*
grant select on table public.patients to authenticated;

create policy "patients_select_own" on public.patients
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create trigger trg_patients_lock_identity
  before update on public.patients
  for each row
  execute function private.fn_namma_arogya_lock_patient_identity();

-- 5. Append-only DPDP consent ledger (`public.patient_consents`)
create table public.patient_consents (
  id              uuid primary key default gen_random_uuid(),
  patient_id      uuid not null references public.patients(id) on delete restrict,
  user_id         text not null references auth."user"(id) on delete restrict,
  consent_type    varchar(48) not null
    check (consent_type in ('dpdp_registration', 'longitudinal_record_sharing')),
  consent_version varchar(32) not null,
  accepted        boolean not null,
  accepted_at     timestamptz not null default now(),
  request_id      varchar(64) not null default ''
);

create index ix_patient_consents_patient_type
  on public.patient_consents (patient_id, consent_type, accepted_at desc);
create index ix_patient_consents_user_id on public.patient_consents (user_id);

alter table public.patient_consents enable row level security;
revoke all on table public.patient_consents from public, anon, authenticated;

grant select on table public.patient_consents to authenticated;

create policy "patient_consents_select_own" on public.patient_consents
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create trigger trg_patient_consents_immutable
  before update or delete on public.patient_consents
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();
