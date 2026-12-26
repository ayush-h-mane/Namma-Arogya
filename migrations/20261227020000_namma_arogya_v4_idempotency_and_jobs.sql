-- Namma Arogya V4: Persistent Idempotency Keys & Background Job Queue
-- Supports stateless multi-instance horizontal scaling, duplicate payment/write protection,
-- and asynchronous retryable background work without slowing user HTTP responses.

create table if not exists public.api_idempotency_keys (
  actor_user_id    text not null,
  idempotency_key  varchar(128) not null,
  method           varchar(10) not null,
  route_path       varchar(255) not null,
  request_hash     varchar(64) not null,
  status_code      integer not null,
  response_body    jsonb not null,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null default (now() + interval '24 hours'),
  primary key (actor_user_id, idempotency_key, route_path)
);

create index if not exists idx_api_idempotency_expires_at
  on public.api_idempotency_keys (expires_at);

alter table public.api_idempotency_keys enable row level security;
revoke all on table public.api_idempotency_keys from public, anon, authenticated;

create table if not exists public.background_jobs (
  id             uuid primary key default gen_random_uuid(),
  job_type       varchar(80) not null,
  payload_json   jsonb not null default '{}'::jsonb,
  status         varchar(24) not null default 'queued'
    check (status in ('queued', 'processing', 'completed', 'failed')),
  attempts       integer not null default 0,
  max_attempts   integer not null default 3,
  run_after      timestamptz not null default now(),
  locked_at      timestamptz,
  completed_at   timestamptz,
  last_error     text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists idx_background_jobs_pending
  on public.background_jobs (status, run_after)
  where status in ('queued', 'processing');

alter table public.background_jobs enable row level security;
revoke all on table public.background_jobs from public, anon, authenticated;
