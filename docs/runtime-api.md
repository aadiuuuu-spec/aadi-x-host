# Aadi X Host Runtime API Contract (v1, locked)

Status: **locked for Phases 1–3** and implemented in the dashboard adapter
(`src/lib/runtime.ts`, `src/app/api/runtime/[...path]/route.ts`,
`src/app/api/projects/[id]/deployments/route.ts`).
It has been contract-tested against the local stub runtime only.
No hosted runtime service has been provisioned and no application can be
hosted until Phase 4 is approved and delivered.

## 1. Integration model

- The browser only talks to the Aadi X Host Next.js server.
- The dashboard server calls the private runtime API with a server-side bearer
  token. The runtime token never reaches browser JavaScript, HTML, client-visible
  environment variables or local storage.
- `RUNTIME_API_URL` must include the version segment, e.g.
  `https://host-api.yourdomain.com/v1`. Paths below are relative to it.
- `RUNTIME_API_TOKEN` is the shared service credential.
- JSON in, JSON out. The dashboard proxy caps request bodies at 1 MB.
- Runtime identifiers must match `[A-Za-z0-9][A-Za-z0-9._:-]{0,127}`.

## 2. Authentication and request headers

Every proxied call is built server-side and carries:

| Header | Value |
| --- | --- |
| `Authorization` | `Bearer <RUNTIME_API_TOKEN>` |
| `X-Request-Source` | `aadi-x-host` |
| `X-Aadi-Tenant-Id` | `<users.id uuid>` — always the session user's id, never client input |
| `X-Request-Id` | Fresh UUID per request |

Additional headers:

| Header | When | Notes |
| --- | --- | --- |
| `Idempotency-Key` | Mutating calls (`POST /apps`, `POST /apps/{appId}/deployments`, `POST /apps/{appId}/domains`) | Forwarded unchanged when the browser supplies a value matching `[A-Za-z0-9._:-]{8,128}` |
| `X-Source-GitHub-Token` | `POST /apps` and `POST /apps/{appId}/deployments` only | The signed-in user's GitHub OAuth token for cloning. The runtime MUST NOT log or persist it; use it only for that request's clone. |

Runtime rules:

- Missing or blank `X-Aadi-Tenant-Id` on an app- or deployment-scoped call:
  `400 {"error":"Tenant header is required."}`
- Wrong service token: `401 {"error":"Unauthorized."}`
- Resource exists but belongs to another tenant: `404` (same body as "not found" —
  never `403`, no existence leak).
- Every list endpoint filters by tenant. Any list without a tenant is `400`.
- Runtime ids (`app_*`, `dep_*`) are globally unique across tenants.

## 3. Error format (D2, locked)

Every non-2xx response from the runtime and from the dashboard API is:

```json
{ "error": "One human-readable sentence." }
```

- `error` is ALWAYS a top-level string. Extra sibling keys are ignored.
- No `{ "code" }` objects, nested details or stack traces.
- Proxy safety net: if an upstream body has `error` as an object with a
  `message` string, the proxy rewrites it to that string. If there is no usable
  message, it substitutes `Hosting request failed.` — the browser can never
  render `[object Object]`.
- Upstream status codes are preserved, except `401`/`403` from the runtime
  (a service-credential problem) which become `502` so the UI does not treat
  them as "sign in again".

Status codes:

| Code | Meaning |
| --- | --- |
| 400 | Invalid input / bad id |
| 401 | Missing or wrong service credential |
| 403 | Forbidden (dashboard → browser only when needed) |
| 404 | Not found or not owned (same body) |
| 409 | Name / hostname conflict |
| 413 | Body too large (proxy) |
| 429 | Quota or rate limit exceeded |
| 500 | Runtime internal error |
| 502 | Proxy could not reach the runtime (or service credential rejected) |
| 503 | Runtime not configured / unhealthy |

## 4. Endpoints

All paths are relative to `RUNTIME_API_URL` (which ends in `/v1`).

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Service health + API version |
| GET | `/capabilities` | Runtime types, limits, features |
| GET | `/apps` | List apps (tenant-filtered) |
| POST | `/apps` | Create an app (orchestrated by the dashboard deploy route) |
| GET | `/apps/{appId}` | Read app config/state |
| PATCH | `/apps/{appId}` | Update app settings (never env values) |
| DELETE | `/apps/{appId}` | Delete an app |
| POST | `/apps/{appId}/deployments` | Queue a deployment |
| GET | `/apps/{appId}/deployments` | List deployments for an app |
| GET | `/apps/{appId}/logs` | Application runtime logs |
| GET | `/apps/{appId}/metrics` | CPU, memory, disk, uptime |
| GET | `/apps/{appId}/env` | List environment variable **keys** |
| PUT | `/apps/{appId}/env` | Replace environment values |
| GET | `/apps/{appId}/domains` | List attached domains |
| POST | `/apps/{appId}/domains` | Attach a domain (pending) |
| DELETE | `/apps/{appId}/domains/{domainId}` | Remove a domain |
| POST | `/apps/{appId}/start` | Start the app |
| POST | `/apps/{appId}/stop` | Stop the app |
| POST | `/apps/{appId}/restart` | Restart the app |
| GET | `/deployments/{deploymentId}` | Read deployment state |
| GET | `/deployments/{deploymentId}/logs` | Read deployment logs |

The dashboard proxy allowlist mirrors this table; anything else returns `404`.

### Request/response shapes

`GET /health` — HTTP 200:

```json
{ "ok": true, "service": "your-runtime", "version": "v1", "time": "2026-01-01T00:00:00.000Z" }
```

A 200 response with `ok: false` is treated as `503` by the dashboard proxy.

`POST /apps` body (built server-side from the project row, user's decrypted env,
and plan limits):

```json
{
  "name": "sample-worker",
  "source": { "type": "github", "repository": "owner/repository", "branch": "main" },
  "runtime": "auto",
  "rootDirectory": "/",
  "buildCommand": "pip install -r requirements.txt",
  "startCommand": "python main.py",
  "resources": { "cpu": 0.5, "memoryMb": 512, "diskMb": 1024 },
  "environment": { "APP_MODE": "production" }
}
```

Response `201`:

```json
{ "app": { "id": "app_123", "status": "created" } }
```

`GET /apps` → `200`:

```json
{
  "apps": [
    {
      "id": "app_123",
      "name": "sample-worker",
      "status": "running",
      "runtime": "python",
      "publicUrl": "https://sample.example.com"
    }
  ]
}
```

`PATCH /apps/{appId}` accepts settings (`rootDirectory`, `buildCommand`,
`startCommand`, `runtime`) and returns `200`. It must not receive environment
values; the dashboard strips `environment` from PATCH bodies and uses
`PUT /apps/{appId}/env` instead.

`PUT /apps/{appId}/env` body: `{ "environment": { "KEY": "value" } }`.
Response `200`: `{ "ok": true, "keys": ["KEY"] }`. Values are never echoed.

`POST /apps/{appId}/deployments` body: `{}` or `{ "commit": "sha?" }`.
Response `202`:

```json
{ "deployment": { "id": "dep_123", "status": "queued", "createdAt": "2026-01-01T00:00:00.000Z" } }
```

`GET /apps/{appId}/deployments` → `200`:

```json
{
  "deployments": [
    { "id": "dep_123", "status": "running", "createdAt": "2026-01-01T00:00:00.000Z", "url": "https://..." }
  ]
}
```

`GET /deployments/{deploymentId}` → `200`:

```json
{ "deployment": { "id": "dep_123", "status": "running", "createdAt": "2026-01-01T00:00:00.000Z", "url": "https://..." } }
```

`GET /apps/{appId}/logs` and `GET /deployments/{deploymentId}/logs` →
`200 { "logs": ["line one", "line two"] }` (or structured log objects).

`GET /apps/{appId}/metrics` → `200` flat metrics, e.g.
`{ "cpuPercent": 12.5, "memoryMb": 64, "memoryLimitMb": 512, "diskMb": 128, "diskLimitMb": 1024, "uptimeSeconds": 300 }`.

`start`, `stop` and `restart` return `2xx` only after accepting the operation.

## 5. Idempotency

- `Idempotency-Key` is honoured for `POST /apps`, `POST /apps/{appId}/deployments`
  and `POST /apps/{appId}/domains`.
- Scope: per tenant, 24 hours. A replay returns the first response unchanged.
- The dashboard forwards the browser's key unchanged on orchestrated deploy
  calls (`POST /api/projects/{id}/deployments`).

## 6. Environment variables

- Values are encrypted at rest in the dashboard database (`env_vars.value_enc`,
  AES-256-GCM, AAD `env:<project_id>`).
- Dashboard responses only ever list keys. Values are write-only and never
  returned by `GET` endpoints.
- The proxy strips `environment`/`env` objects from runtime responses before
  they reach the browser, and runs an extra redaction pass over log lines.
- The runtime must encrypt values at rest on its side, inject them at container
  create, and never return them from any GET.

## 7. Dashboard-side tenant enforcement (defense in depth)

Before any runtime call:

1. The session user is resolved from the cookie against the `sessions` table.
2. App-scoped calls look up `projects.runtime_app_id` + `owner_id`. If the app
   is not owned by the session user, the dashboard returns `404` and the runtime
   is never called.
3. Deployment-scoped calls resolve `deployments.runtime_deployment_id` joined to
   `projects.owner_id` with the same `404` rule.
4. List responses are filtered again against the user's own `runtime_app_id`s.
5. Secret-bearing fields are scrubbed from responses.

## 8. Deployment lifecycle

`queued → preparing → building → deploying → running`

Terminal outcomes: `failed`, `cancelled`. Include timestamps, a failure reason
and a log reference. Do not report `running` until a health check confirms the
process is healthy. The dashboard stores every queued deployment row
(`deployments.runtime_deployment_id`) so deployment-scoped ownership checks
always resolve.

## 9. Runtime isolation obligations (Phase 4+)

These are requirements on the future runtime service, not code in this repo:

- R1: Private network only; firewall denies public access; TLS on the
  control-plane link; constant-time bearer verification.
- R2: Require `X-Aadi-Tenant-Id` on every request; scope every query by tenant;
  cross-tenant ids return `404`; lists without a tenant return `400`.
- R3: One container per app, own network namespace, no shared volumes,
  cgroup v2 CPU/memory/pids limits, disk quota, no Docker socket inside app
  containers, block cloud metadata endpoints (`169.254.169.254`).
- R4: Env values encrypted at rest, injected at container create, never
  returned, scrubbed from logs.
- R5: Never log or persist `X-Source-GitHub-Token`; drop it after the clone.
- R6: Honour `Idempotency-Key` per tenant for 24 hours.
- R7: Enforce the deployment lifecycle and health checks.
- R8: Log retention and pagination (cursor), tail for runtime logs.
- R9: Re-check quotas server-side; over limit → `429 {"error":"Application limit reached for your plan."}`.
- R10: Status codes and string error format exactly as section 3.
- R11: Domain attach returns `pending`; verification/DNS/TLS is Phase 5.

## 10. Local contract tests

The repo ships a stub runtime (in-memory, not a real host):

```bash
# standalone stub runtime
RUNTIME_API_TOKEN=dev-token PORT=4020 npm run mock:runtime

# full end-to-end suite (needs a migrated DATABASE_URL and a production build)
npm run build
DATABASE_URL=postgres://... npm run test:e2e
```

`scripts/test-e2e.mjs` starts a mock GitHub OAuth/API server, the stub runtime
and the production Next server, then verifies: two-account sign-in and session
revocation, per-user project isolation (`404` cross-tenant), blank-PATCH safety,
encrypted env storage, tenant headers on every runtime call, GitHub token only
on create/deploy, idempotency forwarding, deployment row persistence, error
string normalisation, env scrubbing, ZIP import per user, and logout isolation.

## 11. Not included yet

- Phase 4 (real runtime, Docker agent, VPS, real deployments) is **blocked**
  pending explicit VPS approval. Nothing has been provisioned.
- Phase 5 (custom domains, DNS verification, TLS) is blocked pending a domain
  and DNS provider choice.
