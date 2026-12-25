-- Namma Arogya V1 Slice 6 (Track A): Mandatory Doctor TOTP MFA (AAL2) & Session Elevation
-- Additive PostgreSQL 17 migration (strict server-side only; zero anon/authenticated grants)

create table public.doctor_mfa_factors (
  id                    uuid primary key default gen_random_uuid(),
  user_id               text not null references public.doctor_profiles(user_id) on delete cascade,
  factor_type           varchar(16) not null default 'totp' check (factor_type in ('totp')),
  friendly_name         varchar(80) not null default 'Authenticator App',
  secret_ciphertext     text not null,
  status                varchar(16) not null default 'pending'
    check (status in ('pending', 'verified', 'revoked')),
  last_used_step        bigint null,
  recovery_code_hashes  jsonb not null default '[]'::jsonb,
  verified_at           timestamptz null,
  revoked_at            timestamptz null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create unique index uq_doctor_mfa_factors_verified_user
  on public.doctor_mfa_factors (user_id)
  where status = 'verified';

create index ix_doctor_mfa_factors_user_status
  on public.doctor_mfa_factors (user_id, status);

alter table public.doctor_mfa_factors enable row level security;
revoke all on table public.doctor_mfa_factors from public, anon, authenticated;

create table public.doctor_mfa_sessions (
  id                  uuid primary key default gen_random_uuid(),
  user_id             text not null references public.doctor_profiles(user_id) on delete cascade,
  factor_id           uuid not null references public.doctor_mfa_factors(id) on delete cascade,
  session_token_hash  varchar(64) not null,
  elevated_at         timestamptz not null default now(),
  expires_at          timestamptz not null,
  revoked_at          timestamptz null,
  created_at          timestamptz not null default now()
);

create unique index uq_doctor_mfa_sessions_active
  on public.doctor_mfa_sessions (user_id, session_token_hash)
  where revoked_at is null;

create index ix_doctor_mfa_sessions_user_expires
  on public.doctor_mfa_sessions (user_id, expires_at desc);

alter table public.doctor_mfa_sessions enable row level security;
revoke all on table public.doctor_mfa_sessions from public, anon, authenticated;
