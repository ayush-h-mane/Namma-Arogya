-- Namma Arogya V2 (Track C Module 3): Chemist / Pharmacy Portal — Audited Prescription Dispensing
-- Additive PostgreSQL 17 migration on top of Slices 1–6 + V2 Booking + Modules 1 & 2

create table if not exists public.prescription_dispense_logs (
  id                      uuid primary key default gen_random_uuid(),
  clinic_id               uuid not null references public.clinics(id) on delete restrict,
  prescription_id         uuid not null references public.prescriptions(id) on delete restrict,
  patient_id              uuid not null references public.patients(id) on delete restrict,
  dispensed_by_user_id    text not null references public.staff_profiles(user_id) on delete restrict,
  dispense_status         varchar(24) not null
    check (dispense_status in ('dispensed', 'partially_dispensed')),
  dispensed_items_summary text not null default '',
  batch_reference         varchar(100) not null default '',
  pharmacist_notes        text not null default '',
  dispensed_at            timestamptz not null default now(),
  constraint fk_dispense_pharmacist_membership
    foreign key (clinic_id, dispensed_by_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index if not exists ix_prescription_dispense_rx_time
  on public.prescription_dispense_logs (prescription_id, dispensed_at desc);
create index if not exists ix_prescription_dispense_patient_time
  on public.prescription_dispense_logs (patient_id, dispensed_at desc);
create index if not exists ix_prescription_dispense_clinic_time
  on public.prescription_dispense_logs (clinic_id, dispensed_at desc);

alter table public.prescription_dispense_logs enable row level security;
revoke all on table public.prescription_dispense_logs from public, anon, authenticated;
grant select on table public.prescription_dispense_logs to authenticated;

create policy "prescription_dispense_select_patient" on public.prescription_dispense_logs
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

create trigger trg_prescription_dispense_immutable
  before update or delete on public.prescription_dispense_logs
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();
