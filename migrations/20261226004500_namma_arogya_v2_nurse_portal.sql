-- Namma Arogya V2 (Track C Module 2): Nurse Portal — Care Task Queue & Append-Only Vitals Observations
-- Additive PostgreSQL 17 migration on top of Slices 1–6 + V2 Booking + Module 1 Facility Owner

create table if not exists public.nurse_care_tasks (
  id                         uuid primary key default gen_random_uuid(),
  clinic_id                  uuid not null references public.clinics(id) on delete restrict,
  patient_id                 uuid not null references public.patients(id) on delete restrict,
  assigned_by_doctor_user_id text not null references public.doctor_profiles(user_id) on delete restrict,
  title                      varchar(160) not null,
  task_type                  varchar(32) not null default 'vitals'
    check (task_type in ('vitals', 'medication_admin', 'dressing', 'sample_collection', 'observation', 'follow_up')),
  priority                   varchar(16) not null default 'routine'
    check (priority in ('routine', 'urgent')),
  instructions               text not null default '',
  status                     varchar(20) not null default 'pending'
    check (status in ('pending', 'in_progress', 'completed', 'cancelled')),
  completed_by_nurse_user_id text null references public.staff_profiles(user_id) on delete restrict,
  completion_notes           text not null default '',
  completed_at               timestamptz null,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  constraint fk_nurse_tasks_doctor_membership
    foreign key (clinic_id, assigned_by_doctor_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index if not exists ix_nurse_care_tasks_clinic_status
  on public.nurse_care_tasks (clinic_id, status, created_at desc);
create index if not exists ix_nurse_care_tasks_patient
  on public.nurse_care_tasks (patient_id, created_at desc);

alter table public.nurse_care_tasks enable row level security;
revoke all on table public.nurse_care_tasks from public, anon, authenticated;

create table if not exists public.patient_vitals_observations (
  id                        uuid primary key default gen_random_uuid(),
  clinic_id                 uuid not null references public.clinics(id) on delete restrict,
  patient_id                uuid not null references public.patients(id) on delete restrict,
  recorded_by_nurse_user_id text not null references public.staff_profiles(user_id) on delete restrict,
  task_id                   uuid null references public.nurse_care_tasks(id) on delete set null,
  bp_systolic               smallint null check (bp_systolic is null or (bp_systolic >= 40 and bp_systolic <= 300)),
  bp_diastolic              smallint null check (bp_diastolic is null or (bp_diastolic >= 20 and bp_diastolic <= 200)),
  pulse_bpm                 smallint null check (pulse_bpm is null or (pulse_bpm >= 25 and pulse_bpm <= 250)),
  temperature_c             numeric(4,1) null check (temperature_c is null or (temperature_c >= 30.0 and temperature_c <= 45.0)),
  spo2_percent              smallint null check (spo2_percent is null or (spo2_percent >= 50 and spo2_percent <= 100)),
  weight_kg                 numeric(5,2) null check (weight_kg is null or (weight_kg >= 0.5 and weight_kg <= 400.0)),
  observation_note          text not null default '',
  recorded_at               timestamptz not null default now(),
  constraint fk_vitals_nurse_membership
    foreign key (clinic_id, recorded_by_nurse_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index if not exists ix_patient_vitals_patient_time
  on public.patient_vitals_observations (patient_id, recorded_at desc);
create index if not exists ix_patient_vitals_clinic_time
  on public.patient_vitals_observations (clinic_id, recorded_at desc);

alter table public.patient_vitals_observations enable row level security;
revoke all on table public.patient_vitals_observations from public, anon, authenticated;
grant select on table public.patient_vitals_observations to authenticated;

create policy "patient_vitals_select_patient" on public.patient_vitals_observations
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

create trigger trg_patient_vitals_immutable
  before update or delete on public.patient_vitals_observations
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();
