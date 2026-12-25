-- Namma Arogya V2 (Track C Phase 1): Patient Self-Service Appointment Booking & Clinic Queue
-- Additive PostgreSQL 17 migration on top of Slices 1–6

alter table public.appointments
  add column if not exists booked_by_role varchar(16) not null default 'doctor'
    check (booked_by_role in ('doctor', 'patient')),
  add column if not exists cancellation_reason varchar(200) null;

-- Prevent exact-slot double-booking for the same doctor across active scheduled appointments
create unique index if not exists uq_appointments_doctor_active_slot
  on public.appointments (doctor_user_id, scheduled_start_at)
  where status = 'scheduled';

create index if not exists ix_appointments_clinic_status_start
  on public.appointments (clinic_id, status, scheduled_start_at asc);
