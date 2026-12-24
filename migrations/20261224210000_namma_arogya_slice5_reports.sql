-- Namma Arogya V1 Slice 5: Private S3 Diagnostic Reports Vault (`public.clinical_reports`)
-- Additive migration on top of Slices 1–4 (PostgreSQL 17, RLS enabled, soft-retraction immutability trigger)

create or replace function private.fn_namma_arogya_lock_clinical_report()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Clinical report rows cannot be hard-deleted; use soft retraction'
      using errcode = '55000';
  end if;

  if old.upload_status = 'retracted' then
    raise exception 'Retracted clinical report is immutable' using errcode = '55000';
  end if;

  if old.upload_status = 'verified' then
    if new.upload_status = 'retracted'
       and new.retraction_reason is not null
       and length(trim(new.retraction_reason)) >= 5
       and new.id is not distinct from old.id
       and new.encounter_id is not distinct from old.encounter_id
       and new.patient_id is not distinct from old.patient_id
       and new.authoring_clinic_id is not distinct from old.authoring_clinic_id
       and new.authoring_doctor_user_id is not distinct from old.authoring_doctor_user_id
       and new.storage_key is not distinct from old.storage_key
       and new.verified_mime is not distinct from old.verified_mime
       and new.sha256_hex is not distinct from old.sha256_hex then
      return new;
    end if;
    raise exception 'Verified clinical report is immutable; only audited soft-retraction is permitted'
      using errcode = '55000';
  end if;

  return new;
end;
$$;

revoke all on function private.fn_namma_arogya_lock_clinical_report() from public, anon, authenticated;

create table public.clinical_reports (
  id                       uuid primary key default gen_random_uuid(),
  encounter_id             uuid not null references public.encounters(id) on delete restrict,
  patient_id               uuid not null references public.patients(id) on delete restrict,
  authoring_clinic_id      uuid not null references public.clinics(id) on delete restrict,
  authoring_doctor_user_id text not null references public.doctor_profiles(user_id) on delete restrict,
  title                    varchar(160) not null,
  report_category          varchar(32) not null default 'lab'
    check (report_category in ('lab', 'imaging', 'dental_xray', 'discharge_summary', 'other')),
  original_filename        varchar(180) not null,
  storage_key              varchar(255) not null unique,
  declared_mime            varchar(64) not null
    check (declared_mime in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  verified_mime            varchar(64) null
    check (verified_mime is null or verified_mime in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  size_bytes               integer not null check (size_bytes > 0 and size_bytes <= 10485760),
  sha256_hex               varchar(64) null,
  upload_status            varchar(24) not null default 'pending'
    check (upload_status in ('pending', 'verified', 'rejected', 'retracted')),
  magic_bytes_verified     boolean not null default false,
  verified_at              timestamptz null,
  retracted_at             timestamptz null,
  retracted_by             text null,
  retraction_reason        varchar(300) null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint fk_reports_clinic_membership
    foreign key (authoring_clinic_id, authoring_doctor_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index ix_clinical_reports_patient_created on public.clinical_reports (patient_id, created_at desc);
create index ix_clinical_reports_encounter_id on public.clinical_reports (encounter_id, created_at desc);
create index ix_clinical_reports_clinic_doctor on public.clinical_reports (authoring_clinic_id, authoring_doctor_user_id);
create index ix_clinical_reports_doctor_user on public.clinical_reports (authoring_doctor_user_id);

alter table public.clinical_reports enable row level security;
revoke all on table public.clinical_reports from public, anon, authenticated;

-- Read-only Data API policy excluding pending, rejected, and retracted reports from patients
grant select (
  id, encounter_id, patient_id, authoring_clinic_id, authoring_doctor_user_id,
  title, report_category, original_filename, verified_mime, size_bytes,
  upload_status, magic_bytes_verified, verified_at, created_at
) on table public.clinical_reports to authenticated;

create policy "clinical_reports_select_patient_verified_or_author" on public.clinical_reports
  for select
  to authenticated
  using (
    authoring_doctor_user_id = (select auth.uid())
    or (
      upload_status = 'verified'
      and patient_id in (
        select p.id from public.patients p where p.user_id = (select auth.uid())
      )
      and encounter_id in (
        select e.id from public.encounters e where e.status in ('finalized', 'amended')
      )
    )
  );

create trigger trg_clinical_reports_immutable
  before update or delete on public.clinical_reports
  for each row
  execute function private.fn_namma_arogya_lock_clinical_report();
