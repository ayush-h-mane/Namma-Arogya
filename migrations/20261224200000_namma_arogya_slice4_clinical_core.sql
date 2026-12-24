-- Namma Arogya V1 Slice 4: Longitudinal Clinical Records, Prescriptions, Append-Only Addenda & Appointments
-- Additive migration on top of Slices 1–3 (PostgreSQL 17, RLS enabled, security_invoker view, immutability triggers)

-- 0. Covering index for Slice 2 composite FK (resolves db lint unindexed_foreign_keys notice)
create index if not exists ix_doctor_active_sessions_clinic_user
  on public.doctor_active_clinic_sessions (clinic_id, user_id);

-- 1. Hardened PostgreSQL 17 immutability triggers (`SET search_path = ''`, revoked from API roles)
create or replace function private.fn_namma_arogya_lock_finalized_encounter()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Encounters cannot be deleted' using errcode = '55000';
  end if;

  if old.status in ('finalized', 'amended') then
    if old.status = 'finalized'
       and new.status = 'amended'
       and new.id is not distinct from old.id
       and new.patient_id is not distinct from old.patient_id
       and new.authoring_clinic_id is not distinct from old.authoring_clinic_id
       and new.authoring_doctor_user_id is not distinct from old.authoring_doctor_user_id
       and new.discipline is not distinct from old.discipline
       and new.encounter_date is not distinct from old.encounter_date
       and new.chief_complaint is not distinct from old.chief_complaint
       and new.examination_analysis is not distinct from old.examination_analysis
       and new.private_clinical_notes is not distinct from old.private_clinical_notes
       and new.finalized_at is not distinct from old.finalized_at then
      return new;
    end if;
    raise exception 'Finalized encounter is immutable; append a clinical_addenda record instead'
      using errcode = '55000';
  end if;

  return new;
end;
$$;

create or replace function private.fn_namma_arogya_lock_finalized_prescription()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.status in ('finalized', 'amended') then
      raise exception 'Finalized prescription cannot be deleted' using errcode = '55000';
    end if;
    return old;
  end if;

  if old.status in ('finalized', 'amended') then
    if old.status = 'finalized'
       and new.status = 'amended'
       and new.id is not distinct from old.id
       and new.encounter_id is not distinct from old.encounter_id
       and new.patient_id is not distinct from old.patient_id
       and new.authoring_clinic_id is not distinct from old.authoring_clinic_id
       and new.authoring_doctor_user_id is not distinct from old.authoring_doctor_user_id
       and new.notes is not distinct from old.notes
       and new.finalized_at is not distinct from old.finalized_at then
      return new;
    end if;
    raise exception 'Finalized prescription is immutable; append a clinical_addenda record instead'
      using errcode = '55000';
  end if;

  return new;
end;
$$;

create or replace function private.fn_namma_arogya_lock_prescription_item()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parent_status varchar(20);
  target_rx_id uuid;
begin
  target_rx_id := coalesce(new.prescription_id, old.prescription_id);
  select p.status into parent_status
  from public.prescriptions p
  where p.id = target_rx_id;

  if parent_status in ('finalized', 'amended') then
    raise exception 'Items on a finalized prescription are immutable' using errcode = '55000';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function private.fn_namma_arogya_lock_finalized_encounter() from public, anon, authenticated;
revoke all on function private.fn_namma_arogya_lock_finalized_prescription() from public, anon, authenticated;
revoke all on function private.fn_namma_arogya_lock_prescription_item() from public, anon, authenticated;

-- 2. Longitudinal encounters (`public.encounters`, draft -> finalized -> amended)
-- `examination_analysis` is patient-visible once finalized (OD-09); `private_clinical_notes` stays doctor-only.
create table public.encounters (
  id                       uuid primary key default gen_random_uuid(),
  patient_id               uuid not null references public.patients(id) on delete restrict,
  authoring_clinic_id      uuid not null references public.clinics(id) on delete restrict,
  authoring_doctor_user_id text not null references public.doctor_profiles(user_id) on delete restrict,
  discipline               varchar(20) not null check (discipline in ('medical', 'dental')),
  encounter_date           date not null default current_date,
  chief_complaint          text not null,
  examination_analysis     text not null default '',
  private_clinical_notes   text null,
  status                   varchar(20) not null default 'draft'
    check (status in ('draft', 'finalized', 'amended')),
  finalized_at             timestamptz null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint fk_encounters_clinic_membership
    foreign key (authoring_clinic_id, authoring_doctor_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index ix_encounters_patient_date on public.encounters (patient_id, encounter_date desc, created_at desc);
create index ix_encounters_clinic_doctor on public.encounters (authoring_clinic_id, authoring_doctor_user_id);
create index ix_encounters_doctor_user on public.encounters (authoring_doctor_user_id);

alter table public.encounters enable row level security;
revoke all on table public.encounters from public, anon, authenticated;

-- Column-level SELECT excludes private_clinical_notes from general Data API access (ADR-04 / OD-09)
grant select (
  id, patient_id, authoring_clinic_id, authoring_doctor_user_id, discipline,
  encounter_date, chief_complaint, examination_analysis, status, finalized_at,
  created_at, updated_at
) on table public.encounters to authenticated;

create policy "encounters_select_patient_finalized_or_author" on public.encounters
  for select
  to authenticated
  using (
    authoring_doctor_user_id = (select auth.uid())
    or (
      status in ('finalized', 'amended')
      and patient_id in (
        select p.id from public.patients p where p.user_id = (select auth.uid())
      )
    )
  );

create trigger trg_encounters_immutable
  before update or delete on public.encounters
  for each row
  execute function private.fn_namma_arogya_lock_finalized_encounter();

-- Patient-safe security_invoker view strictly excluding drafts & private_clinical_notes (ADR-04 / OD-09)
create view public.v_patient_encounter_read
with (security_invoker = true) as
select
  e.id,
  e.patient_id,
  e.authoring_clinic_id,
  e.authoring_doctor_user_id,
  e.discipline,
  e.encounter_date,
  e.chief_complaint,
  e.examination_analysis,
  e.status,
  e.finalized_at,
  e.created_at,
  e.updated_at
from public.encounters e
where e.status in ('finalized', 'amended');

revoke all on table public.v_patient_encounter_read from public, anon, authenticated;
grant select on table public.v_patient_encounter_read to authenticated;

-- 3. Immutable structured Medical & Dental History + Surgeries (`public.medical_dental_history_entries`)
create table public.medical_dental_history_entries (
  id                       uuid primary key default gen_random_uuid(),
  patient_id               uuid not null references public.patients(id) on delete restrict,
  authoring_clinic_id      uuid not null references public.clinics(id) on delete restrict,
  authoring_doctor_user_id text not null references public.doctor_profiles(user_id) on delete restrict,
  encounter_id             uuid null references public.encounters(id) on delete restrict,
  category                 varchar(32) not null
    check (category in ('allergy', 'medical_condition', 'dental_history', 'surgery')),
  title                    varchar(160) not null,
  clinical_status          varchar(24) not null default 'active'
    check (clinical_status in ('active', 'resolved', 'completed')),
  recorded_date            date not null default current_date,
  details                  text not null default '',
  created_at               timestamptz not null default now(),
  constraint fk_history_clinic_membership
    foreign key (authoring_clinic_id, authoring_doctor_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index ix_history_patient_cat_date
  on public.medical_dental_history_entries (patient_id, category, recorded_date desc, created_at desc);
create index ix_history_clinic_doctor
  on public.medical_dental_history_entries (authoring_clinic_id, authoring_doctor_user_id);
create index ix_history_doctor_user
  on public.medical_dental_history_entries (authoring_doctor_user_id);
create index ix_history_encounter_id
  on public.medical_dental_history_entries (encounter_id);

alter table public.medical_dental_history_entries enable row level security;
revoke all on table public.medical_dental_history_entries from public, anon, authenticated;
grant select on table public.medical_dental_history_entries to authenticated;

create policy "history_entries_select_patient_or_author" on public.medical_dental_history_entries
  for select
  to authenticated
  using (
    authoring_doctor_user_id = (select auth.uid())
    or patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

create trigger trg_history_entries_immutable
  before update or delete on public.medical_dental_history_entries
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();

-- 4. Prescriptions & Structured Medication Items (`public.prescriptions`, `public.prescription_items`)
create table public.prescriptions (
  id                       uuid primary key default gen_random_uuid(),
  encounter_id             uuid not null references public.encounters(id) on delete restrict,
  patient_id               uuid not null references public.patients(id) on delete restrict,
  authoring_clinic_id      uuid not null references public.clinics(id) on delete restrict,
  authoring_doctor_user_id text not null references public.doctor_profiles(user_id) on delete restrict,
  notes                    text not null default '',
  status                   varchar(20) not null default 'draft'
    check (status in ('draft', 'finalized', 'amended')),
  finalized_at             timestamptz null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint fk_prescriptions_clinic_membership
    foreign key (authoring_clinic_id, authoring_doctor_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index ix_prescriptions_patient_created on public.prescriptions (patient_id, created_at desc);
create index ix_prescriptions_encounter_id on public.prescriptions (encounter_id);
create index ix_prescriptions_clinic_doctor on public.prescriptions (authoring_clinic_id, authoring_doctor_user_id);
create index ix_prescriptions_doctor_user on public.prescriptions (authoring_doctor_user_id);

alter table public.prescriptions enable row level security;
revoke all on table public.prescriptions from public, anon, authenticated;
grant select on table public.prescriptions to authenticated;

create policy "prescriptions_select_patient_finalized_or_author" on public.prescriptions
  for select
  to authenticated
  using (
    authoring_doctor_user_id = (select auth.uid())
    or (
      status in ('finalized', 'amended')
      and patient_id in (
        select p.id from public.patients p where p.user_id = (select auth.uid())
      )
    )
  );

create trigger trg_prescriptions_immutable
  before update or delete on public.prescriptions
  for each row
  execute function private.fn_namma_arogya_lock_finalized_prescription();

create table public.prescription_items (
  id              uuid primary key default gen_random_uuid(),
  prescription_id uuid not null references public.prescriptions(id) on delete cascade,
  medicine_name   varchar(160) not null,
  dosage          varchar(80) not null,
  frequency       varchar(80) not null,
  duration        varchar(80) not null,
  instructions    text not null default '',
  sort_order      integer not null default 0
);

create index ix_prescription_items_rx_order on public.prescription_items (prescription_id, sort_order asc);

alter table public.prescription_items enable row level security;
revoke all on table public.prescription_items from public, anon, authenticated;
grant select on table public.prescription_items to authenticated;

create policy "prescription_items_select_via_rx" on public.prescription_items
  for select
  to authenticated
  using (
    prescription_id in (
      select rx.id
      from public.prescriptions rx
      where rx.authoring_doctor_user_id = (select auth.uid())
         or (
           rx.status in ('finalized', 'amended')
           and rx.patient_id in (
             select p.id from public.patients p where p.user_id = (select auth.uid())
           )
         )
    )
  );

create trigger trg_prescription_items_immutable
  before insert or update or delete on public.prescription_items
  for each row
  execute function private.fn_namma_arogya_lock_prescription_item();

-- 5. Append-Only Clinical Correction Addenda (`public.clinical_addenda`, OD-08 Option A)
create table public.clinical_addenda (
  id                       uuid primary key default gen_random_uuid(),
  target_type              varchar(32) not null
    check (target_type in ('encounter', 'prescription', 'history_entry')),
  target_id                uuid not null,
  encounter_id             uuid null references public.encounters(id) on delete restrict,
  patient_id               uuid not null references public.patients(id) on delete restrict,
  authoring_clinic_id      uuid not null references public.clinics(id) on delete restrict,
  authoring_doctor_user_id text not null references public.doctor_profiles(user_id) on delete restrict,
  reason                   varchar(200) not null,
  correction_text          text not null,
  created_at               timestamptz not null default now(),
  constraint fk_addenda_clinic_membership
    foreign key (authoring_clinic_id, authoring_doctor_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index ix_addenda_patient_created on public.clinical_addenda (patient_id, created_at asc);
create index ix_addenda_target on public.clinical_addenda (target_type, target_id, created_at asc);
create index ix_addenda_encounter_id on public.clinical_addenda (encounter_id);
create index ix_addenda_clinic_doctor on public.clinical_addenda (authoring_clinic_id, authoring_doctor_user_id);
create index ix_addenda_doctor_user on public.clinical_addenda (authoring_doctor_user_id);

alter table public.clinical_addenda enable row level security;
revoke all on table public.clinical_addenda from public, anon, authenticated;
grant select on table public.clinical_addenda to authenticated;

create policy "clinical_addenda_select_patient_or_author" on public.clinical_addenda
  for select
  to authenticated
  using (
    authoring_doctor_user_id = (select auth.uid())
    or patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

create trigger trg_clinical_addenda_immutable
  before update or delete on public.clinical_addenda
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();

-- 6. Doctor-Created Follow-Up Appointments (`public.appointments`, OD-05 Option A)
create table public.appointments (
  id                 uuid primary key default gen_random_uuid(),
  patient_id         uuid not null references public.patients(id) on delete restrict,
  clinic_id          uuid not null references public.clinics(id) on delete restrict,
  doctor_user_id     text not null references public.doctor_profiles(user_id) on delete restrict,
  encounter_id       uuid null references public.encounters(id) on delete restrict,
  scheduled_start_at timestamptz not null,
  scheduled_end_at   timestamptz not null,
  visit_type         varchar(32) not null default 'follow_up'
    check (visit_type in ('consultation', 'follow_up', 'dental_procedure', 'review')),
  status             varchar(24) not null default 'scheduled'
    check (status in ('scheduled', 'completed', 'cancelled')),
  notes              text not null default '',
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint fk_appointments_clinic_membership
    foreign key (clinic_id, doctor_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict,
  constraint chk_appointments_time_window check (scheduled_end_at > scheduled_start_at)
);

create index ix_appointments_patient_start on public.appointments (patient_id, scheduled_start_at desc);
create index ix_appointments_clinic_doctor on public.appointments (clinic_id, doctor_user_id, scheduled_start_at desc);
create index ix_appointments_doctor_user on public.appointments (doctor_user_id);
create index ix_appointments_encounter_id on public.appointments (encounter_id);

alter table public.appointments enable row level security;
revoke all on table public.appointments from public, anon, authenticated;
grant select on table public.appointments to authenticated;

create policy "appointments_select_patient_or_doctor" on public.appointments
  for select
  to authenticated
  using (
    doctor_user_id = (select auth.uid())
    or patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );
