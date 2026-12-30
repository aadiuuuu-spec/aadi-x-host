-- 0002_bot_hosting.sql — Telegram bot hosting queue (private panel, 3 slots).

begin;

create table if not exists hosted_bots (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users(id) on delete cascade,
  name text not null,
  purpose text not null default '',
  source_type text not null default 'none' check (source_type in ('repo', 'zip', 'none')),
  repo_url text not null default '',
  source_zip bytea,
  source_zip_name text,
  source_zip_size int,
  bot_token_enc text not null,
  status text not null default 'queued'
    check (status in ('queued', 'deploying', 'running', 'stopped', 'failed')),
  status_note text not null default '',
  deployed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hosted_bots_owner_idx on hosted_bots (owner_id, created_at desc);

commit;
