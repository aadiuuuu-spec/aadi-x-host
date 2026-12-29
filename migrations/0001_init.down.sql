-- 0001_init.down.sql — reverses 0001_init.sql.
-- Destructive: drops every table created by the initial migration.
-- Run manually with: npm run db:migrate -- down 0001_init

begin;

drop table if exists audit_events;
drop table if exists domains;
drop table if exists deployments;
drop table if exists env_vars;
drop table if exists projects;
drop table if exists sessions;
drop table if exists github_connections;
drop table if exists users;
drop table if exists plans;

commit;
