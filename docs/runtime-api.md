# Aadi X Host Runtime API Contract (Draft)

This document defines the integration boundary for connecting Aadi X Host to an independently operated hosting platform. It is a proposal, not an assertion that these endpoints already exist.

## Integration model

The browser talks only to the Aadi X Host application. The Aadi X Host server calls the private runtime API using a server-side credential. Never put the runtime API key in browser JavaScript, local storage, HTML, or client-visible environment variables.

The runtime API should use HTTPS and a versioned base path, for example:

`https://host-api.example.com/v1`

Recommended authentication: bearer token or signed service-to-service requests, with rotation and revocation support. Scope credentials to the Aadi X Host control plane. Configure the dashboard with server-only `RUNTIME_API_URL` and `RUNTIME_API_TOKEN` environment variables. The browser never receives the runtime token. For private GitHub repositories, the dashboard forwards the connected owner's GitHub OAuth token in the `X-Source-GitHub-Token` header only during `POST /apps`; the runtime must use it only for the initial clone and must never persist or log it. A GitHub App installation token is preferable for a production multi-user product.

## Common requirements

- JSON request and response bodies.
- Stable application, deployment and log identifiers.
- Idempotency key support for create/deploy/restart requests.
- Consistent error format: `{ "error": { "code": "...", "message": "..." } }`.
- Tenant/owner authorization on every resource operation.
- Pagination for app lists, deployments and logs.
- Asynchronous deployment jobs with a pollable status or event stream.
- No shell access or arbitrary host-level filesystem access through the public API.

## Proposed endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Control-plane health and API version |
| GET | `/capabilities` | Runtime types, limits and supported features |
| POST | `/apps` | Create an application from source metadata |
| GET | `/apps` | List applications |
| GET | `/apps/{appId}` | Read application configuration and state |
| PATCH | `/apps/{appId}` | Update app configuration |
| DELETE | `/apps/{appId}` | Delete an application |
| POST | `/apps/{appId}/deployments` | Queue a deployment |
| GET | `/apps/{appId}/deployments` | List deployment history |
| GET | `/deployments/{deploymentId}` | Read build/deploy state |
| GET | `/deployments/{deploymentId}/logs` | Read build logs |
| GET | `/apps/{appId}/logs` | Read runtime logs |
| POST | `/apps/{appId}/start` | Start the app |
| POST | `/apps/{appId}/stop` | Stop the app |
| POST | `/apps/{appId}/restart` | Restart the app |
| GET | `/apps/{appId}/metrics` | Read CPU, memory, disk and uptime |
| GET | `/apps/{appId}/domains` | List app domains |
| POST | `/apps/{appId}/domains` | Attach a domain |
| DELETE | `/apps/{appId}/domains/{domainId}` | Remove a domain |

## Response shapes used by the dashboard

- `GET /health`: HTTP 200 JSON such as `{ "ok": true, "service": "your-runtime", "version": "v1" }`.
- `GET /apps`: `{ "apps": [{ "id": "app_123", "name": "sample-worker", "status": "running", "runtime": "python", "publicUrl": "https://..." }] }`.
- `POST /apps`: `{ "app": { "id": "app_123", "status": "created" } }`.
- `PATCH /apps/{appId}`: HTTP 200 JSON confirming the update.
- `GET /apps/{appId}/deployments`: `{ "deployments": [{ "id": "dep_123", "status": "running", "createdAt": "ISO-8601", "url": "https://..." }] }`.
- `POST /apps/{appId}/deployments`: `{ "deployment": { "id": "dep_123", "status": "queued" } }`.
- `GET /apps/{appId}/logs`: `{ "logs": ["line one", "line two"] }` (or structured log objects).
- `start`, `stop` and `restart` return HTTP 2xx only after accepting the requested operation.

The runtime must return non-2xx responses with a JSON `error` field when an operation fails. Do not return success until the operation is accepted.
## Suggested app creation payload

```json
{
  "name": "sample-worker",
  "source": {
    "type": "github",
    "repository": "owner/repository",
    "branch": "main",
    "commit": "optional-commit-sha"
  },
  "runtime": "auto",
  "rootDirectory": "/",
  "buildCommand": "pip install -r requirements.txt",
  "startCommand": "python main.py",
  "environment": {
    "APP_MODE": "production"
  },
  "resources": {
    "cpu": 1,
    "memoryMb": 512,
    "diskMb": 1024
  }
}
```

The create-app response must include an application identifier, for example `{ "app": { "id": "app_123", "status": "created" } }`. The create-deployment response must include a deployment identifier, for example `{ "deployment": { "id": "dep_123", "status": "queued" } }`. The dashboard uses the returned `app.id` to patch settings and request later deployments. The runtime should support `runtime: "auto"` by inspecting repository manifests and selecting Python, Node.js or static hosting; it should also accept explicit runtime values. For ZIP imports, Aadi X Host first creates a private GitHub repository and then passes the repository source to the runtime. If the runtime accepts direct archives, it must validate archive paths and unpack into an isolated workspace.

Environment values must be encrypted at rest, masked in responses and logs, and never returned after write. Use a dedicated secret update endpoint if needed rather than echoing values in app details.

## Suggested deployment lifecycle

`queued → preparing → building → deploying → running`

Terminal outcomes: `failed`, `cancelled`. Include timestamps, a failure code and a deployment log reference. Do not report `running` until a health check confirms the process is healthy.

## Required isolation and safety

- Each project runs in its own container or equivalent sandbox.
- Never run untrusted project commands in the Next.js process or on the control-plane host.
- Enforce CPU, RAM, disk, process, execution-time and network limits.
- Apply outbound network policy and block access to cloud metadata/host control sockets.
- Keep secrets out of build logs and process listings.
- Prevent cross-user access to files, volumes, logs, domains and environment variables.
- Apply quotas and abuse controls before exposing the service to additional users.

## Dashboard integration already implemented

The Next.js server proxies these allowlisted routes to your API: `GET /health`, `GET /capabilities`, `GET|POST /apps`, `GET|PATCH|DELETE /apps/{appId}`, `GET|POST /apps/{appId}/deployments`, `POST /apps/{appId}/start|stop|restart`, `GET /apps/{appId}/logs|metrics|domains`, `POST /apps/{appId}/domains`, `DELETE /apps/{appId}/domains/{domainId}`, `GET /deployments/{deploymentId}`, and `GET /deployments/{deploymentId}/logs`. All calls are owner-authenticated by the dashboard and forwarded server-side. The UI verifies `/health`, creates an app, updates settings, and queues deployments. The runtime API itself still needs to be supplied and tested.

## What to provide to finish the adapter

1. Runtime API base URL and API version.
2. OpenAPI/Swagger document or exact request/response examples.
3. Authentication method and required headers.
4. Whether GitHub repository URLs can be cloned by the runtime, and how private repository credentials are passed safely.
5. ZIP upload limits and supported runtimes.
6. How logs are streamed or paginated.
7. Domain/port allocation and health-check behaviour.
