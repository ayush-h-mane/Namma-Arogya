-- Namma Arogya V3 (Module E): Platform Admin Governance (9th Portal),
-- Reusable Doctor Prescription Templates & Cross-Clinic Patient Referrals (PostgreSQL 17)

-- 1. Platform Admins (`public.platform_admins`, strictly zero default clinical PHI visibility)
create table if not exists public.platform_admins (
  user_id    text primary key references auth."user"(id) on delete restrict,
  full_name  varchar(150) not null,
  status     varchar(16) not null default 'active'
    check (status in ('active', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.platform_admins enable row level security;
revoke all on table public.platform_admins from public, anon, authenticated;
grant select on table public.platform_admins to authenticated;

create policy "platform_admins_select_own" on public.platform_admins
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 2. Doctor Reusable Prescription Templates (`public.doctor_prescription_templates`)
create table if not exists public.doctor_prescription_templates (
  id             uuid primary key default gen_random_uuid(),
  clinic_id      uuid not null references public.clinics(id) on delete restrict,
  doctor_user_id text not null references auth."user"(id) on delete restrict,
  template_name  varchar(120) not null,
  specialty      varchar(100) not null default '',
  notes          text not null default '',
  items_json     jsonb not null default '[]'::jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint uq_doctor_rx_template_name unique (clinic_id, doctor_user_id, template_name)
);

create index if not exists ix_doctor_rx_templates_lookup
  on public.doctor_prescription_templates (clinic_id, doctor_user_id, template_name);

alter table public.doctor_prescription_templates enable row level security;
revoke all on table public.doctor_prescription_templates from public, anon, authenticated;

-- 3. Cross-Clinic Specialist Referrals (`public.patient_referrals`)
create table if not exists public.patient_referrals (
  id                         uuid primary key default gen_random_uuid(),
  patient_id                 uuid not null references public.patients(id) on delete restrict,
  from_clinic_id             uuid not null references public.clinics(id) on delete restrict,
  from_doctor_user_id        text not null references auth."user"(id) on delete restrict,
  to_clinic_id               uuid null references public.clinics(id) on delete restrict,
  target_specialty           varchar(120) not null,
  urgency                    varchar(20) not null default 'routine'
    check (urgency in ('routine', 'urgent', 'emergency')),
  reason                     text not null,
  status                     varchar(20) not null default 'open'
    check (status in ('open', 'accepted', 'completed', 'cancelled')),
  accepted_by_doctor_user_id text null references auth."user"(id) on delete restrict,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now()
);

create index if not exists ix_patient_referrals_patient_created
  on public.patient_referrals (patient_id, created_at desc);

create index if not exists ix_patient_referrals_target_clinic
  on public.patient_referrals (to_clinic_id, status, created_at desc)
  where to_clinic_id is not null;

alter table public.patient_referrals enable row level security;
revoke all on table public.patient_referrals from public, anon, authenticated;
grant select on table public.patient_referrals to authenticated;

create policy "patient_referrals_select_patient" on public.patient_referrals
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );
