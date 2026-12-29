-- 0001_init.sql — multi-user schema for Aadi X Host (PostgreSQL 13+; target 15+).
-- gen_random_uuid() is built into PostgreSQL 13+, so no extension is required.

begin;

create table if not exists plans (
  name text primary key,
  max_apps int not null,
  max_cpu numeric(4,2) not null,
  max_memory_mb int not null,
  max_disk_mb int not null,
  max_concurrent_builds int not null
);

insert into plans (name, max_apps, max_cpu, max_memory_mb, max_disk_mb, max_concurrent_builds)
values ('free', 5, 0.5, 512, 1024, 1)
on conflict (name) do nothing;

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  github_id bigint not null unique,
  login text not null,
  display_name text,
  avatar_url text,
  role text not null default 'user' check (role in ('user', 'admin')),
  plan text not null default 'free' references plans(name),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);
create unique index if not exists users_login_lower_idx on users (lower(login));

create table if not exists github_connections (
  user_id uuid primary key references users(id) on delete cascade,
  access_token_enc text not null,
  scopes text,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists sessions (
  id_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  user_agent text
);
create index if not exists sessions_user_idx on sessions (user_id);
create index if not exists sessions_expires_idx on sessions (expires_at);

create table if not exists projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users(id) on delete cascade,
  name text not null,
  source_type text not null check (source_type in ('github', 'zip')),
  repo_full_name text not null,
  repo_url text not null,
  default_branch text not null default 'main',
  is_private boolean not null default true,
  runtime text not null default 'auto'
    check (runtime in ('auto', 'node', 'python', 'static')),
  root_directory text not null default '/',
  build_command text not null default '',
  start_command text not null default '',
  cpu_limit numeric(4,2),
  memory_limit_mb int,
  disk_limit_mb int,
  runtime_app_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint projects_owner_repo_key unique (owner_id, repo_full_name)
);
create index if not exists projects_owner_idx on projects (owner_id, created_at desc);

create table if not exists env_vars (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  key text not null,
  value_enc text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, key)
);

create table if not exists deployments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  runtime_deployment_id text not null unique,
  status text not null default 'queued',
  url text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists deployments_project_idx on deployments (project_id, created_at desc);

create table if not exists domains (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  hostname text not null unique,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  verified_at timestamptz
);
create index if not exists domains_project_idx on domains (project_id);

create table if not exists audit_events (
  id bigserial primary key,
  user_id uuid references users(id) on delete set null,
  action text not null,
  resource_type text not null,
  resource_id text,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_events_user_idx on audit_events (user_id, created_at desc);

commit;
