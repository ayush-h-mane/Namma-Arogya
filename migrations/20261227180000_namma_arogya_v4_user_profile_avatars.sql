-- Namma Arogya V4: Cross-Portal Account Profile & Image Avatar Storage (Zero-PHI)
-- Additive PostgreSQL 17 migration (pure LF line endings)

create table if not exists public.user_profile_avatars (
  user_id      text primary key references auth."user"(id) on delete cascade,
  mime_type    varchar(32) not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  image_base64 text not null,
  byte_size    integer not null check (byte_size > 0 and byte_size <= 184320),
  sha256_hex   varchar(64) not null,
  updated_at   timestamptz not null default now()
);

alter table public.user_profile_avatars enable row level security;
revoke all on table public.user_profile_avatars from public, anon, authenticated;

drop policy if exists user_profile_avatars_self_rw on public.user_profile_avatars;

create policy user_profile_avatars_self_rw
  on public.user_profile_avatars
  for all
  using (user_id = current_setting('app.current_user_id', true))
  with check (user_id = current_setting('app.current_user_id', true));
