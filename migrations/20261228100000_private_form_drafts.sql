-- Temporary work in progress, never part of the clinical record.
create table if not exists public.private_form_drafts (
  actor_id text not null,
  scope_hash varchar(64) not null,
  revision uuid not null,
  ciphertext text not null check (ciphertext like 'enc:v1:%'),
  expires_at timestamptz not null default now() + interval '24 hours',
  primary key (actor_id, scope_hash)
);
create index if not exists private_form_drafts_expiry on public.private_form_drafts(expires_at);
alter table public.private_form_drafts enable row level security;
revoke all on public.private_form_drafts from public, anon, authenticated;
