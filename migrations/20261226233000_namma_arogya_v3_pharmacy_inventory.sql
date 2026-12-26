-- Namma Arogya V3 (Module C): Pharmacy Stock Inventory, Batch & Expiry Tracking &
-- Doctor Prescription Substitution Approval Workflow (PostgreSQL 17)

-- 1. Extend immutable prescription dispense logs with optional batch/expiry/pricing capture
alter table public.prescription_dispense_logs
  add column if not exists batch_number varchar(64) null,
  add column if not exists expiry_date date null,
  add column if not exists unit_price_paise integer null
    check (unit_price_paise is null or unit_price_paise >= 0);

-- 2. Clinic-Scoped Pharmacy Inventory (`public.pharmacy_inventory_items`)
create table if not exists public.pharmacy_inventory_items (
  id                 uuid primary key default gen_random_uuid(),
  clinic_id          uuid not null references public.clinics(id) on delete restrict,
  medicine_name      varchar(160) not null,
  generic_name       varchar(160) not null default '',
  batch_number       varchar(64) not null,
  expiry_date        date not null,
  quantity_in_stock  integer not null default 0 check (quantity_in_stock >= 0),
  reorder_level      integer not null default 10 check (reorder_level >= 0),
  unit_price_paise   integer not null default 0 check (unit_price_paise >= 0),
  updated_by_user_id text not null references auth."user"(id) on delete restrict,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint uq_pharmacy_inventory_batch unique (clinic_id, medicine_name, batch_number)
);

create index if not exists ix_pharmacy_inventory_clinic_expiry
  on public.pharmacy_inventory_items (clinic_id, expiry_date asc);

alter table public.pharmacy_inventory_items enable row level security;
revoke all on table public.pharmacy_inventory_items from public, anon, authenticated;

-- 3. Pharmacist Substitution Requests -> Doctor Approval (`public.prescription_substitution_requests`)
create table if not exists public.prescription_substitution_requests (
  id                          uuid primary key default gen_random_uuid(),
  clinic_id                   uuid not null references public.clinics(id) on delete restrict,
  prescription_id             uuid not null references public.prescriptions(id) on delete restrict,
  patient_id                  uuid not null references public.patients(id) on delete restrict,
  requested_by_user_id        text not null references auth."user"(id) on delete restrict,
  original_medicine           varchar(160) not null,
  proposed_medicine           varchar(160) not null,
  reason                      text not null,
  status                      varchar(20) not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  reviewed_by_doctor_user_id  text null references auth."user"(id) on delete restrict,
  reviewer_notes              text not null default '',
  reviewed_at                 timestamptz null,
  created_at                  timestamptz not null default now()
);

create index if not exists ix_prescription_substitutions_clinic_status
  on public.prescription_substitution_requests (clinic_id, status, created_at desc);

create index if not exists ix_prescription_substitutions_patient
  on public.prescription_substitution_requests (patient_id, created_at desc);

alter table public.prescription_substitution_requests enable row level security;
revoke all on table public.prescription_substitution_requests from public, anon, authenticated;
grant select on table public.prescription_substitution_requests to authenticated;

create policy "prescription_substitutions_select_patient" on public.prescription_substitution_requests
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );
