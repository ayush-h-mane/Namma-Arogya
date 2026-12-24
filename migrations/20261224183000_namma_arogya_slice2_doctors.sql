-- Namma Arogya V1 Slice 2: Participating Clinics, Verified Doctors & Doctor-Only Active Clinic Session Lock
-- Additive migration on top of 20261224174500_namma_arogya_slice1.sql (PostgreSQL 17, RLS enabled on all tables)

-- 1. Participating clinics (`public.clinics`, operator-provisioned in V1)
create table public.clinics (
  id          uuid primary key default gen_random_uuid(),
  slug        varchar(80) not null unique
    check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  clinic_code varchar(24) not null unique,
  name        varchar(150) not null,
  city        varchar(80) not null default 'Bengaluru',
  state       varchar(80) not null default 'Karnataka',
  status      varchar(20) not null default 'active'
    check (status in ('active', 'suspended', 'archived')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.clinics enable row level security;
revoke all on table public.clinics from public, anon, authenticated;

-- 2. Verified doctor credentials (`public.doctor_profiles`, zero public self-signup per OD-06)
create table public.doctor_profiles (
  user_id             text primary key references auth."user"(id) on delete restrict,
  full_name           varchar(150) not null,
  registration_number varchar(64) not null unique,
  discipline          varchar(20) not null check (discipline in ('medical', 'dental')),
  specialty           varchar(100) not null default 'General Medicine',
  verification_status varchar(24) not null default 'verified'
    check (verification_status in ('pending', 'verified', 'suspended')),
  verified_at         timestamptz null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

alter table public.doctor_profiles enable row level security;
revoke all on table public.doctor_profiles from public, anon, authenticated;
grant select on table public.doctor_profiles to authenticated;

create policy "doctor_profiles_select_own" on public.doctor_profiles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 3. Multi-clinic staff/doctor memberships (`public.clinic_memberships`)
create table public.clinic_memberships (
  id         uuid primary key default gen_random_uuid(),
  clinic_id  uuid not null references public.clinics(id) on delete restrict,
  user_id    text not null references auth."user"(id) on delete restrict,
  role_code  varchar(32) not null
    check (role_code in ('doctor', 'clinic_owner', 'clinic_admin', 'nurse', 'receptionist')),
  status     varchar(20) not null default 'active'
    check (status in ('active', 'suspended', 'revoked')),
  joined_at  timestamptz not null default now(),
  revoked_at timestamptz null,
  constraint uq_clinic_memberships_clinic_user unique (clinic_id, user_id)
);

create index ix_clinic_memberships_user_id on public.clinic_memberships (user_id);
create index ix_clinic_memberships_clinic_status on public.clinic_memberships (clinic_id, status);

alter table public.clinic_memberships enable row level security;
revoke all on table public.clinic_memberships from public, anon, authenticated;
grant select on table public.clinic_memberships to authenticated;

create policy "clinic_memberships_select_own" on public.clinic_memberships
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Allow authenticated members to read clinics they actively belong to (read-only via Data API)
grant select on table public.clinics to authenticated;

create policy "clinics_select_member" on public.clinics
  for select
  to authenticated
  using (
    id in (
      select cm.clinic_id
      from public.clinic_memberships cm
      where cm.user_id = (select auth.uid())
        and cm.status = 'active'
    )
  );

-- 4. Doctor-ONLY single active clinic session lease (`public.doctor_active_clinic_sessions`)
-- Patients and non-doctor staff NEVER touch this table.
-- Composite FK structurally guarantees a doctor can only hold a lease for a clinic they belong to.
create table public.doctor_active_clinic_sessions (
  user_id            text primary key references public.doctor_profiles(user_id) on delete restrict,
  clinic_id          uuid not null,
  session_token_hash varchar(64) not null,
  session_version    integer not null default 1 check (session_version >= 1),
  acquired_at        timestamptz not null default now(),
  last_seen_at       timestamptz not null default now(),
  expires_at         timestamptz not null,
  released_at        timestamptz null,
  constraint fk_doctor_session_clinic_membership
    foreign key (clinic_id, user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index ix_doctor_active_sessions_clinic_id
  on public.doctor_active_clinic_sessions (clinic_id);
create index ix_doctor_active_sessions_expires_at
  on public.doctor_active_clinic_sessions (expires_at);

alter table public.doctor_active_clinic_sessions enable row level security;
revoke all on table public.doctor_active_clinic_sessions from public, anon, authenticated;
grant select on table public.doctor_active_clinic_sessions to authenticated;

create policy "doctor_active_sessions_select_own" on public.doctor_active_clinic_sessions
  for select
  to authenticated
  using ((select auth.uid()) = user_id);
