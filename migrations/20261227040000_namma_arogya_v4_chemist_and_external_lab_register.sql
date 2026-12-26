-- Namma Arogya V4: Standalone Chemist (Store Address, License, GSTIN) & External Lab Technician Registration
-- Additive PostgreSQL 17 migration

alter table public.clinics
  drop constraint if exists clinics_facility_type_check;

alter table public.clinics
  add constraint clinics_facility_type_check
  check (facility_type in ('clinic', 'hospital', 'dental_clinic', 'diagnostic_center', 'pharmacy'));

alter table public.clinics
  add column if not exists gstin_number varchar(15) null,
  add column if not exists is_external_facility boolean not null default false;

create unique index if not exists uq_clinics_gstin_number_ci
  on public.clinics (upper(gstin_number))
  where gstin_number is not null;

alter table public.staff_profiles
  add column if not exists contact_phone varchar(24) not null default '',
  add column if not exists store_or_lab_address varchar(300) not null default '',
  add column if not exists gstin_number varchar(15) null,
  add column if not exists is_external boolean not null default false;

create unique index if not exists uq_staff_profiles_gstin_ci
  on public.staff_profiles (upper(gstin_number))
  where gstin_number is not null;
