-- Namma Arogya V2 (Track C Module 4): Receptionist / Front-Desk Check-In & Appointment Queue Portal
-- Additive PostgreSQL 17 migration on top of Slices 1–6 + V2 Booking + Modules 1–3

alter table public.appointments
  drop constraint if exists appointments_status_check;

alter table public.appointments
  add constraint appointments_status_check
  check (status in ('scheduled', 'checked_in', 'completed', 'cancelled', 'no_show'));

alter table public.appointments
  drop constraint if exists appointments_booked_by_role_check;

alter table public.appointments
  add constraint appointments_booked_by_role_check
  check (booked_by_role in ('doctor', 'patient', 'receptionist'));

alter table public.appointments
  add column if not exists checked_in_at timestamptz null,
  add column if not exists checked_in_by_user_id text null references public.staff_profiles(user_id) on delete restrict,
  add column if not exists queue_token varchar(16) null,
  add column if not exists checkin_date date null;

-- Checked-in appointments hold the doctor's active slot until completed, cancelled, or marked no_show
drop index if exists public.uq_appointments_doctor_active_slot;

create unique index uq_appointments_doctor_active_slot
  on public.appointments (doctor_user_id, scheduled_start_at)
  where status in ('scheduled', 'checked_in');

create unique index if not exists uq_appointments_clinic_daily_token
  on public.appointments (clinic_id, checkin_date, queue_token)
  where queue_token is not null;

create index if not exists ix_appointments_clinic_checkin_queue
  on public.appointments (clinic_id, status, checked_in_at asc, scheduled_start_at asc);

create index if not exists ix_appointments_checked_in_by
  on public.appointments (checked_in_by_user_id)
  where checked_in_by_user_id is not null;
