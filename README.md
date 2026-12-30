# Aadi X Host

A multi-user hosting control center built with Next.js, TypeScript, PostgreSQL and
Tailwind CSS. It is designed to connect to **your own hosting infrastructure** —
not Render, Railway, Koyeb or another third-party application host.

The dashboard and the runtime engine are separate systems:

- This repository contains the control panel: GitHub sign-in, per-user
  workspaces, GitHub/ZIP source import, project configuration, encrypted env
  storage and the server-side runtime adapter.
- Your background hosting platform will provide isolated builds, persistent
  processes, networking, storage and runtime telemetry (Phase 4 — not built yet).
- The runtime adapter follows the locked contract in `docs/runtime-api.md`. It
  stays inactive until `HOSTED_RUNTIME_ENABLED=true` and a real runtime API URL
  and token are configured.

## Status (Phases 1–3 complete, Phase 4 blocked)

- **Phase 1 — Database + auth foundation:** done. PostgreSQL schema
  (`migrations/0001_init.sql`), multi-user GitHub OAuth, revocable server-side
  sessions, encrypted GitHub tokens, per-user project CRUD with ownership checks.
- **Phase 2 — Persistent workspace:** done. Projects, settings and environment
  variables are stored in PostgreSQL. The legacy browser project list is only
  read once for the import banner. Blank PATCH no longer erases build/start
  commands.
- **Phase 3 — Tenant-aware runtime adapter:** done. Locked contract headers
  (`X-Aadi-Tenant-Id`, `X-Request-Id`, `Idempotency-Key`,
  `X-Source-GitHub-Token` on create/deploy only), string-only error responses,
  deployment tracking, env scrubbing and a local stub runtime for contract tests.
- **Phase 4 — Real runtime + VPS:** not started. No VPS is provisioned and no
  application can be hosted yet.
- **Phase 5 — Domains/DNS/TLS:** not started; blocked on a domain and DNS
  provider choice.

## Dashboard features

- Multi-user GitHub sign-in (any GitHub account; free plan defaults).
- Revocable server-side sessions stored in PostgreSQL; the cookie only carries
  a session id and profile display fields.
- Private/public repository browsing and import per signed-in user.
- ZIP intake into a newly created private GitHub repository under the user's
  own account.
- ZIP path validation, upload limits and secret/build-folder exclusions.
- Server-persisted project settings and encrypted environment variables
  (values are write-only and never returned).
- Tenant isolation on every project, deployment, runtime call and list.
- Responsive workspace with overview, projects, deployments, activity, runtime
  and settings screens.
- Honest pending states: the UI does not invent deployments, uptime, resource
  usage or successful runtime actions.

## Telegram bot hosting panel

`/bots` is a private panel (owner logins and admins only) for queuing Telegram
bots that are deployed from the hosting side. Each account gets 3 slots
(`BOT_SLOTS`).

- Submit a bot: name, optional description, source (GitHub repo link, ZIP up
  to 4 MB, or no source) and the bot token from @BotFather.
- Tokens are encrypted with `SECRETS_KEY` (AES-256-GCM, AAD `bot_token:<user_id>`)
  and are never returned in list responses; the "Copy token" button fetches one
  on demand.
- The panel tracks status (`queued → deploying → running → stopped → failed`),
  a free-form note (live URL / bot username), and the last deploy time.
- Removing an entry frees its slot. Uploaded ZIPs can be downloaded again from
  the card.

Apply `migrations/0002_bot_hosting.sql` with `npm run db:migrate` before using
the page. If the page says the panel is not enabled, set `BOT_PANEL_OWNERS` to
your GitHub login (comma-separated) or sign in as an admin
(`BOOTSTRAP_ADMIN_LOGIN`).

## Runtime integration

Read [docs/runtime-api.md](docs/runtime-api.md) for the locked v1 contract.
The runtime connection is not marked connected until a real runtime API is
implemented and verified.

Required runtime capabilities (Phase 4+):

- Isolated container/sandbox per application.
- Python and Node.js build/runtime support.
- Persistent background processes and restart policies.
- Build and runtime logs.
- Port allocation, reverse proxy, HTTPS and domains.
- Persistent volumes and per-app resource limits.
- CPU, memory, disk and health metrics.
- Server-side authentication and tenant isolation.

Do not execute uploaded source inside the Next.js web process. Treat all
uploaded code as untrusted.

## Required environment variables

Set these in the deployment environment. Never commit real values.

| Key | Purpose |
| --- | --- |
| `GITHUB_CLIENT_ID` | GitHub OAuth App client ID |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App client secret |
| `AUTH_SECRET` | Random secret, at least 32 characters; encrypts the session cookie |
| `DATABASE_URL` | PostgreSQL connection string (13+, target 15+) |
| `SECRETS_KEY` | 32-byte base64 key; encrypts GitHub tokens and env values at rest |
| `BOOTSTRAP_ADMIN_LOGIN` | Optional GitHub login promoted to `role=admin` on first sign-in |
| `MULTI_USER_AUTH` | Defaults to enabled; set `false` only to pause sign-ins |
| `HOSTED_RUNTIME_ENABLED` | Keep `false` until the runtime service exists |
| `RUNTIME_API_URL` | Runtime API base URL including `/v1` (server-side only) |
| `RUNTIME_API_TOKEN` | Runtime service credential (server-side only) |
| `DATABASE_SSL_CA` / `DATABASE_SSL_CA_PATH` | Optional private CA bundle for PostgreSQL TLS |
| `DATABASE_SSL_MODE` | Set to `disable` only for explicit local TLS opt-out |
| `LEGACY_VERCEL_DEPLOY_ENABLED` | Disabled by default; enables the legacy route for owned projects only |
| `BOT_PANEL_OWNERS` | Comma-separated GitHub logins allowed to use `/bots` (defaults to `aadiuuuu-spec`; admins always allowed) |
| `BOT_SLOTS` | Number of bot hosting slots per account (default `3`, max `20`) |

Generate `SECRETS_KEY` with `openssl rand -base64 32`. Generate `AUTH_SECRET`
with at least 32 random characters.

The legacy Vercel adapter route (`/api/deploy/vercel`) is **disabled by
default** and returns `410` while disabled. It can be re-enabled only with
`LEGACY_VERCEL_DEPLOY_ENABLED=true` (plus `VERCEL_TOKEN`, optional
`VERCEL_TEAM_ID`/`VERCEL_TEAM_SLUG`); when enabled it refuses any repository or
Vercel project not owned by the signed-in user and namespaces Vercel projects by
the full GitHub `owner/name` to prevent cross-tenant collisions. The new
dashboard does not call it. It is not the Aadi X Host runtime engine.

### GitHub OAuth App

- Homepage URL: `https://aadi-x-host-aadi-d894.vercel.app`
- Authorization callback URL: `https://aadi-x-host-aadi-d894.vercel.app/api/github/callback`

## Database setup and migrations

Plain SQL migrations live in `migrations/` and are applied by
`scripts/db-migrate.mjs` (uses `pg`; no ORM).

```bash
npm run db:migrate                 # apply pending migrations
npm run db:migrate -- status       # show applied/pending
npm run db:migrate -- down 0001_init   # roll back (destructive)
npm run db:migrate -- up           # re-apply
```

`0001_init.down.sql` drops all tables created by the initial migration. Take a
backup before rolling back production data.

## Local development

```bash
npm install
cp .env.example .env.local
# fill in DATABASE_URL, AUTH_SECRET, SECRETS_KEY, GitHub OAuth values
npm run db:migrate
npm run dev
```

### Checks and production build

```bash
npm run typecheck
npm run lint
NODE_OPTIONS="--max-old-space-size=512" npm run build
```

`next.config.ts` limits build workers to one and disables the extra webpack
build worker so the production build stays inside small containers. Lint runs
as its own gate (`npm run lint`), not a second time inside `next build`.

### End-to-end contract tests

`scripts/test-e2e.mjs` starts a mock GitHub OAuth/API server, the in-memory
stub runtime (`scripts/mock-runtime.mjs`) and the production Next server, then
tests two-account auth, project ownership, env encryption, deployment
orchestration, tenant headers, idempotency, error normalisation, secret
scrubbing, ZIP import and logout revocation against a real PostgreSQL database.

```bash
npm run build
DATABASE_URL=postgres://user:pass@127.0.0.1:5432/aadi_x_host_test npm run test:e2e
```

The test wipes application rows in the target database. It refuses non-local
databases unless `E2E_ALLOW_DB_RESET=1` is explicitly set.

Standalone stub runtime:

```bash
RUNTIME_API_TOKEN=dev-token PORT=4020 npm run mock:runtime
```

## ZIP import limits

- 4 MB compressed upload
- 10 MB expanded content
- 50 files maximum
- Rejects path traversal, dotenv files, private keys, credential files,
  dependency folders and build output folders
- Creates a private GitHub repository; it does not execute uploaded scripts

## Current limitations

- No real hosting runtime, VPS, domains, DNS verification or TLS yet
  (Phases 4–5 are blocked pending approval/inputs).
- `HOSTED_RUNTIME_ENABLED` should stay `false` until a runtime exists; with it
  disabled, deploy/runtime endpoints return a clear 503.
- The Activity screen is a placeholder; audit events are recorded in the
  `audit_events` table but no activity API is exposed yet.
- Legacy Vercel deployment route is kept for compatibility only.

## Security

- GitHub OAuth tokens are encrypted at rest (`github_connections.access_token_enc`),
  never placed in session cookies or browser responses.
- Session cookies are HttpOnly, Secure in production, SameSite=Lax and carry
  only a hashed-at-rest session id plus display fields. Logout revokes the row.
- Environment-variable values are encrypted at rest and write-only; responses
  list keys only.
- Every project/app/deployment lookup is scoped by `owner_id`; cross-tenant ids
  return 404 without leaking existence.
- The runtime proxy strips secret-bearing fields (including scalar tokens) and
  redacts log lines. Runtime PATCH requests can only change settings; resource
  fields (`resources`, CPU/RAM/disk, plan) are rejected.
- GitHub OAuth `state` is HMAC-signed and bound to a short-lived HttpOnly
  browser nonce cookie; the callback rejects missing or mismatched nonces.
- Plan quotas are enforced server-side for project creation, ZIP/legacy import
  and CPU/RAM/disk settings (locked transaction per user; `429` over quota).
- PostgreSQL TLS in production uses full certificate verification
  (`rejectUnauthorized: true`), with optional private CA via `DATABASE_SSL_CA`.
- Deployment records validate runtime deployment ids and refuse to insert,
  update or backfill an id owned by another project.
- Mutating API requests reject mismatched `Origin` headers; baseline security
  headers are sent on every response.
- Legacy `/api/deploy/vercel` is disabled by default (see above).
- Uploaded ZIP contents are validated and never executed by the dashboard.
- Runtime workloads must be isolated from each other and from the control panel.
