-- Namma Arogya V2 (Track C Module 5): Lab / Diagnostic Technician Portal
-- Additive PostgreSQL 17 migration on top of Slices 1–6 + V2 Booking + Modules 1–4

alter table public.clinic_memberships
  drop constraint if exists clinic_memberships_role_code_check;

alter table public.clinic_memberships
  add constraint clinic_memberships_role_code_check
  check (role_code in ('doctor', 'clinic_owner', 'clinic_admin', 'nurse', 'receptionist', 'pharmacist', 'lab_technician'));

alter table public.staff_profiles
  drop constraint if exists staff_profiles_staff_role_check;

alter table public.staff_profiles
  add constraint staff_profiles_staff_role_check
  check (staff_role in ('nurse', 'pharmacist', 'clinic_admin', 'receptionist', 'lab_technician'));

create table if not exists public.lab_diagnostic_orders (
  id                         uuid primary key default gen_random_uuid(),
  clinic_id                  uuid not null references public.clinics(id) on delete restrict,
  patient_id                 uuid not null references public.patients(id) on delete restrict,
  encounter_id               uuid not null references public.encounters(id) on delete restrict,
  ordered_by_doctor_user_id  text not null references public.doctor_profiles(user_id) on delete restrict,
  test_name                  varchar(160) not null,
  order_category             varchar(32) not null default 'lab'
    check (order_category in ('lab', 'imaging', 'dental_xray', 'discharge_summary', 'other')),
  priority                   varchar(16) not null default 'routine'
    check (priority in ('routine', 'urgent')),
  specimen_or_instructions   text not null default '',
  status                     varchar(24) not null default 'ordered'
    check (status in ('ordered', 'sample_collected', 'completed', 'cancelled')),
  report_id                  uuid null references public.clinical_reports(id) on delete restrict,
  processed_by_user_id       text null references public.staff_profiles(user_id) on delete restrict,
  technician_notes           text not null default '',
  sample_collected_at        timestamptz null,
  completed_at               timestamptz null,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  constraint fk_lab_orders_doctor_membership
    foreign key (clinic_id, ordered_by_doctor_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index if not exists ix_lab_orders_clinic_status
  on public.lab_diagnostic_orders (clinic_id, status, priority desc, created_at desc);
create index if not exists ix_lab_orders_patient_created
  on public.lab_diagnostic_orders (patient_id, created_at desc);
create index if not exists ix_lab_orders_encounter
  on public.lab_diagnostic_orders (encounter_id);
create index if not exists ix_lab_orders_report
  on public.lab_diagnostic_orders (report_id)
  where report_id is not null;
create index if not exists ix_lab_orders_processed_by
  on public.lab_diagnostic_orders (processed_by_user_id)
  where processed_by_user_id is not null;

alter table public.lab_diagnostic_orders enable row level security;
revoke all on table public.lab_diagnostic_orders from public, anon, authenticated;
grant select on table public.lab_diagnostic_orders to authenticated;

create policy "lab_orders_select_patient_or_ordering_doctor" on public.lab_diagnostic_orders
  for select
  to authenticated
  using (
    ordered_by_doctor_user_id = (select auth.uid())
    or patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );
