-- Namma Arogya V3 (Module B): Hospital / Clinic Manager Portal, Staff Shifts, Wards & Beds,
-- Inpatient Admissions, Append-Only Nurse Shift Handovers & Overdue Task Escalations (PG17)

-- 1. Staff Shifts (`public.staff_shifts`) — clinic-scoped scheduling with zero PHI
create table if not exists public.staff_shifts (
  id                  uuid primary key default gen_random_uuid(),
  clinic_id           uuid not null references public.clinics(id) on delete restrict,
  staff_user_id       text not null references auth."user"(id) on delete restrict,
  role_code           varchar(32) not null,
  ward_or_department  varchar(100) not null default 'OPD',
  shift_label         varchar(24) not null
    check (shift_label in ('morning', 'evening', 'night', 'general')),
  shift_date          date not null,
  status              varchar(20) not null default 'scheduled'
    check (status in ('scheduled', 'on_duty', 'completed', 'on_leave', 'cancelled')),
  assigned_by_user_id text not null references auth."user"(id) on delete restrict,
  notes               text not null default '',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists ix_staff_shifts_clinic_date
  on public.staff_shifts (clinic_id, shift_date desc, status);

create index if not exists ix_staff_shifts_staff
  on public.staff_shifts (staff_user_id, shift_date desc);

alter table public.staff_shifts enable row level security;
revoke all on table public.staff_shifts from public, anon, authenticated;

-- 2. Clinic Wards & Beds (`public.clinic_wards_beds`)
create table if not exists public.clinic_wards_beds (
  id               uuid primary key default gen_random_uuid(),
  clinic_id        uuid not null references public.clinics(id) on delete restrict,
  ward_name        varchar(80) not null,
  bed_code         varchar(32) not null,
  bed_type         varchar(32) not null default 'general'
    check (bed_type in ('general', 'semi_private', 'private', 'icu', 'emergency', 'maternity', 'pediatric')),
  status           varchar(20) not null default 'available'
    check (status in ('available', 'occupied', 'maintenance', 'reserved')),
  daily_rate_paise integer not null default 0 check (daily_rate_paise >= 0),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint uq_clinic_wards_beds_code unique (clinic_id, ward_name, bed_code)
);

create index if not exists ix_clinic_wards_beds_clinic_status
  on public.clinic_wards_beds (clinic_id, status, ward_name);

alter table public.clinic_wards_beds enable row level security;
revoke all on table public.clinic_wards_beds from public, anon, authenticated;

-- 3. Inpatient Admissions (`public.patient_admissions`)
create table if not exists public.patient_admissions (
  id                       uuid primary key default gen_random_uuid(),
  clinic_id                uuid not null references public.clinics(id) on delete restrict,
  patient_id               uuid not null references public.patients(id) on delete restrict,
  bed_id                   uuid null references public.clinic_wards_beds(id) on delete restrict,
  admitting_doctor_user_id text not null references auth."user"(id) on delete restrict,
  ward_name                varchar(80) not null,
  admission_reason         text not null,
  status                   varchar(20) not null default 'admitted'
    check (status in ('admitted', 'discharged', 'transferred')),
  admitted_at              timestamptz not null default now(),
  discharged_at            timestamptz null,
  discharge_notes          text not null default '',
  updated_at               timestamptz not null default now()
);

create index if not exists ix_patient_admissions_clinic_status
  on public.patient_admissions (clinic_id, status, admitted_at desc);

create index if not exists ix_patient_admissions_patient
  on public.patient_admissions (patient_id, admitted_at desc);

alter table public.patient_admissions enable row level security;
revoke all on table public.patient_admissions from public, anon, authenticated;
grant select on table public.patient_admissions to authenticated;

create policy "patient_admissions_select_own" on public.patient_admissions
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

-- 4. Nurse Shift Handovers (`public.nurse_shift_handovers`)
-- Append-only content; only a single acknowledgement (`incoming_nurse_user_id` + `acknowledged_at`) is permitted.
create or replace function private.fn_namma_arogya_lock_nurse_handover()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'nurse_shift_handovers cannot be deleted' using errcode = '55000';
  end if;
  if old.acknowledged_at is not null then
    raise exception 'Acknowledged nurse handover is immutable' using errcode = '55000';
  end if;
  if new.id is distinct from old.id
     or new.clinic_id is distinct from old.clinic_id
     or new.ward_name is distinct from old.ward_name
     or new.shift_label is distinct from old.shift_label
     or new.outgoing_nurse_user_id is distinct from old.outgoing_nurse_user_id
     or new.pending_task_count is distinct from old.pending_task_count
     or new.handover_notes is distinct from old.handover_notes
     or new.created_at is distinct from old.created_at then
    raise exception 'nurse_shift_handovers clinical content is immutable' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke all on function private.fn_namma_arogya_lock_nurse_handover() from public, anon, authenticated;

create table if not exists public.nurse_shift_handovers (
  id                     uuid primary key default gen_random_uuid(),
  clinic_id              uuid not null references public.clinics(id) on delete restrict,
  ward_name              varchar(80) not null,
  shift_label            varchar(24) not null
    check (shift_label in ('morning', 'evening', 'night', 'general')),
  outgoing_nurse_user_id text not null references auth."user"(id) on delete restrict,
  incoming_nurse_user_id text null references auth."user"(id) on delete restrict,
  pending_task_count     integer not null default 0 check (pending_task_count >= 0),
  handover_notes         text not null,
  acknowledged_at        timestamptz null,
  created_at             timestamptz not null default now()
);

create index if not exists ix_nurse_shift_handovers_clinic_created
  on public.nurse_shift_handovers (clinic_id, created_at desc);

alter table public.nurse_shift_handovers enable row level security;
revoke all on table public.nurse_shift_handovers from public, anon, authenticated;

create trigger trg_nurse_shift_handovers_lock
  before update or delete on public.nurse_shift_handovers
  for each row
  execute function private.fn_namma_arogya_lock_nurse_handover();

-- 5. Nurse Task Escalations (`public.nurse_task_escalations`) — strictly immutable append-only log
create table if not exists public.nurse_task_escalations (
  id                   uuid primary key default gen_random_uuid(),
  clinic_id            uuid not null references public.clinics(id) on delete restrict,
  task_id              uuid not null references public.nurse_care_tasks(id) on delete restrict,
  escalated_by_user_id text not null references auth."user"(id) on delete restrict,
  severity             varchar(16) not null default 'high'
    check (severity in ('medium', 'high', 'critical')),
  reason               text not null,
  created_at           timestamptz not null default now()
);

create index if not exists ix_nurse_task_escalations_clinic_created
  on public.nurse_task_escalations (clinic_id, created_at desc);

alter table public.nurse_task_escalations enable row level security;
revoke all on table public.nurse_task_escalations from public, anon, authenticated;

create trigger trg_nurse_task_escalations_immutable
  before update or delete on public.nurse_task_escalations
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();
