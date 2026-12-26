-- Namma Arogya V3 Security Hardening: Privileged Role TOTP MFA (AAL2)
-- Supports mandatory TOTP MFA across all privileged portal roles (Platform Admin, Owner, Manager,
-- Insurer, Nurse, Pharmacist, Receptionist, Lab Technician) when ENFORCE_PRIVILEGED_MFA=true.
-- Strictly server-side with RLS enabled and zero anon/authenticated grants.

create table if not exists public.privileged_mfa_factors (
  id                    uuid primary key default gen_random_uuid(),
  user_id               text not null references auth."user"(id) on delete cascade,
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

create unique index if not exists uq_privileged_mfa_factors_verified_user
  on public.privileged_mfa_factors (user_id)
  where status = 'verified';

create index if not exists ix_privileged_mfa_factors_user_status
  on public.privileged_mfa_factors (user_id, status);

alter table public.privileged_mfa_factors enable row level security;
revoke all on table public.privileged_mfa_factors from public, anon, authenticated;

create table if not exists public.privileged_mfa_sessions (
  id                  uuid primary key default gen_random_uuid(),
  user_id             text not null references auth."user"(id) on delete cascade,
  factor_id           uuid not null references public.privileged_mfa_factors(id) on delete cascade,
  session_token_hash  varchar(64) not null,
  elevated_at         timestamptz not null default now(),
  expires_at          timestamptz not null,
  revoked_at          timestamptz null,
  created_at          timestamptz not null default now()
);

create unique index if not exists uq_privileged_mfa_sessions_active
  on public.privileged_mfa_sessions (user_id, session_token_hash)
  where revoked_at is null;

create index if not exists ix_privileged_mfa_sessions_user_expires
  on public.privileged_mfa_sessions (user_id, expires_at desc);

alter table public.privileged_mfa_sessions enable row level security;
revoke all on table public.privileged_mfa_sessions from public, anon, authenticated;
