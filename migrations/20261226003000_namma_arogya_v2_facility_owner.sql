-- Namma Arogya V2 (Track C Module 1): Clinic / Hospital Owner Portal, License Registration & Staff Provisioning
-- Additive PostgreSQL 17 migration on top of Slices 1–6 + V2 Booking

alter table public.clinics
  add column if not exists facility_type varchar(24) not null default 'clinic'
    check (facility_type in ('clinic', 'hospital', 'dental_clinic', 'diagnostic_center')),
  add column if not exists license_number varchar(80) null,
  add column if not exists address_line varchar(300) not null default '',
  add column if not exists contact_phone varchar(24) not null default '',
  add column if not exists owner_user_id text null references auth."user"(id) on delete restrict;

create unique index if not exists uq_clinics_license_number_ci
  on public.clinics (lower(license_number))
  where license_number is not null;

create index if not exists ix_clinics_owner_user_id
  on public.clinics (owner_user_id)
  where owner_user_id is not null;

-- Extend clinic_memberships role_code allowlist to include pharmacist for Module 3 readiness
alter table public.clinic_memberships
  drop constraint if exists clinic_memberships_role_code_check;

alter table public.clinic_memberships
  add constraint clinic_memberships_role_code_check
  check (role_code in ('doctor', 'clinic_owner', 'clinic_admin', 'nurse', 'receptionist', 'pharmacist'));

-- Clinic / Hospital Owner profile table (strictly separate from patients & doctors)
create table if not exists public.clinic_owner_profiles (
  user_id       text primary key references auth."user"(id) on delete restrict,
  full_name     varchar(150) not null,
  contact_phone varchar(24) not null default '',
  status        varchar(20) not null default 'active'
    check (status in ('active', 'suspended')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

alter table public.clinic_owner_profiles enable row level security;
revoke all on table public.clinic_owner_profiles from public, anon, authenticated;
grant select on table public.clinic_owner_profiles to authenticated;

create policy "clinic_owner_profiles_select_own" on public.clinic_owner_profiles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Unified staff profile metadata for nurses, pharmacists, and clinic administrators (Modules 1–3)
create table if not exists public.staff_profiles (
  user_id             text primary key references auth."user"(id) on delete restrict,
  full_name           varchar(150) not null,
  staff_role          varchar(32) not null
    check (staff_role in ('nurse', 'pharmacist', 'clinic_admin', 'receptionist')),
  license_number      varchar(80) null,
  verification_status varchar(24) not null default 'verified'
    check (verification_status in ('pending', 'verified', 'suspended')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

alter table public.staff_profiles enable row level security;
revoke all on table public.staff_profiles from public, anon, authenticated;
grant select on table public.staff_profiles to authenticated;

create policy "staff_profiles_select_own" on public.staff_profiles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);
