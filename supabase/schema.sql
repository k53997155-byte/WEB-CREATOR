-- ============================================================================
-- SASUKE DEPLOY — Supabase schema (tables, constraints, RLS policies)
-- Run this in Supabase SQL Editor (or `psql "$SUPABASE_DB_URL" -f supabase/schema.sql`).
-- The bot server uses the SERVICE ROLE key; it bypasses RLS by design.
-- All anon/authenticated access is locked to each user's own rows (read-only).
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- users
create table if not exists public.users (
  telegram_id  bigint primary key,
  role         text not null default 'USER' check (role in ('USER', 'OWNER')),
  is_active    boolean not null default false,
  created_at   timestamptz not null default now(),
  activated_at timestamptz
);

-- Only 9083549811 may ever be OWNER. The owner is always active.
-- Nobody (including service role mistakes) can insert another OWNER or demote the owner.
create or replace function public.enforce_single_owner() returns trigger
language plpgsql as $$
begin
  if new.telegram_id = 9083549811 then
    new.role := 'OWNER';
    new.is_active := true;
  elsif new.role = 'OWNER' then
    raise exception 'Only telegram_id 9083549811 can be OWNER';
  elsif tg_op = 'UPDATE' and old.telegram_id = 9083549811 then
    raise exception 'The OWNER record cannot be modified';
  end if;
  return new;
end $$;

drop trigger if exists users_enforce_single_owner on public.users;
create trigger users_enforce_single_owner
  before insert or update on public.users
  for each row execute function public.enforce_single_owner();

create or replace function public.block_owner_delete() returns trigger
language plpgsql as $$
begin
  if old.telegram_id = 9083549811 then
    raise exception 'The OWNER cannot be deleted';
  end if;
  return old;
end $$;

drop trigger if exists users_block_owner_delete on public.users;
create trigger users_block_owner_delete
  before delete on public.users
  for each row execute function public.block_owner_delete();

-- ---------------------------------------------------------------- projects
create table if not exists public.projects (
  id                  bigserial primary key,
  owner_telegram_id   bigint not null references public.users(telegram_id) on delete cascade,
  name                text not null,
  site_url            text,
  netlify_site_id     text,
  status              text not null default 'draft',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists projects_owner_idx on public.projects (owner_telegram_id);

-- ---------------------------------------------------------------- project_files
create table if not exists public.project_files (
  id           bigserial primary key,
  project_id   bigint not null references public.projects(id) on delete cascade,
  file_path    text not null,
  storage_path text not null,
  size_bytes   integer not null default 0,
  content_type text not null default 'application/octet-stream',
  created_at   timestamptz not null default now(),
  unique (project_id, file_path)
);
create index if not exists project_files_project_idx on public.project_files (project_id);

-- ---------------------------------------------------------------- deployments
create table if not exists public.deployments (
  id             bigserial primary key,
  project_id     bigint not null references public.projects(id) on delete cascade,
  status         text not null,
  deployment_url text,
  created_at     timestamptz not null default now()
);
create index if not exists deployments_project_idx on public.deployments (project_id);

-- ---------------------------------------------------------------- bot_settings
create table if not exists public.bot_settings (
  setting_key   text primary key,
  setting_value jsonb not null,
  updated_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------- activity_logs
create table if not exists public.activity_logs (
  id          bigserial primary key,
  telegram_id bigint,
  action      text not null,
  details     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists activity_logs_created_idx on public.activity_logs (created_at desc);

-- ---------------------------------------------------------------- bot_versions
create table if not exists public.bot_versions (
  version     bigserial primary key,
  label       text,
  backup_data jsonb not null,
  created_at  timestamptz not null default now()
);

-- ============================================================================
-- Row Level Security
-- ============================================================================
alter table public.users          enable row level security;
alter table public.projects       enable row level security;
alter table public.project_files  enable row level security;
alter table public.deployments    enable row level security;
alter table public.bot_settings   enable row level security;
alter table public.activity_logs  enable row level security;
alter table public.bot_versions   enable row level security;

-- Telegram id claim carried in the Supabase JWT (metadata or top-level claim).
create or replace function public.current_telegram_id() returns text
language sql stable as $$
  select coalesce(
    auth.jwt() -> 'user_metadata' ->> 'telegram_id',
    auth.jwt() ->> 'telegram_id'
  );
$$;

-- No anon access at all. Authenticated users can only read their own rows.
drop policy if exists users_select_own on public.users;
create policy users_select_own on public.users
  for select to authenticated
  using (telegram_id::text = public.current_telegram_id());

drop policy if exists projects_select_own on public.projects;
create policy projects_select_own on public.projects
  for select to authenticated
  using (owner_telegram_id::text = public.current_telegram_id());

drop policy if exists project_files_select_own on public.project_files;
create policy project_files_select_own on public.project_files
  for select to authenticated
  using (exists (
    select 1 from public.projects p
    where p.id = project_files.project_id
      and p.owner_telegram_id::text = public.current_telegram_id()
  ));

drop policy if exists deployments_select_own on public.deployments;
create policy deployments_select_own on public.deployments
  for select to authenticated
  using (exists (
    select 1 from public.projects p
    where p.id = deployments.project_id
      and p.owner_telegram_id::text = public.current_telegram_id()
  ));

drop policy if exists activity_logs_select_own on public.activity_logs;
create policy activity_logs_select_own on public.activity_logs
  for select to authenticated
  using (telegram_id::text = public.current_telegram_id());

-- Bot texts/theme are non-sensitive and needed by any signed-in user.
drop policy if exists bot_settings_select_authenticated on public.bot_settings;
create policy bot_settings_select_authenticated on public.bot_settings
  for select to authenticated using (true);

-- bot_versions stays service-role only (no policy => no anon/authenticated access).
-- Writes on every table are service-role only (no insert/update/delete policies).

-- ============================================================================
-- Storage bucket for project files (private; served through signed URLs / Netlify)
-- ============================================================================
insert into storage.buckets (id, name, public)
values ('project-files', 'project-files', false)
on conflict (id) do nothing;

drop policy if exists project_files_storage_select_own on storage.objects;
create policy project_files_storage_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'project-files'
    and (storage.foldername(name))[1] = public.current_telegram_id()
  );
-- Uploads/deletes on storage are performed by the server with the service role key.
