# Aadi X Host

A private owner-only hosting control center built with Next.js, TypeScript and Tailwind CSS.

## Product direction

Aadi X Host is designed to connect to **your own hosting infrastructure**. It does not require Render, Railway, Koyeb or another third-party application host. The web dashboard and the runtime engine are separate systems:

- This repository contains the control panel, GitHub source import, ZIP intake and project configuration experience.
- Your background hosting platform will provide isolated builds, persistent processes, networking, storage and runtime telemetry.
- The server-side runtime adapter is implemented against the contract in `docs/runtime-api.md`. It remains inactive until you provide your own API URL and token.

## Dashboard features

- Owner-only access restricted to GitHub account \`aadiuuuu-spec\`.
- GitHub OAuth with encrypted HttpOnly session cookie.
- Private/public repository browsing and import.
- ZIP intake into a newly created private GitHub repository.
- ZIP path validation, upload limits and secret/build-folder exclusions.
- Responsive workspace with animated overview, projects, deployments, activity, runtime and settings screens.
- Project build settings and environment-variable editor UI.
- Runtime API setup panel and an explicit API contract.
- Honest pending states: the UI does not invent deployments, uptime, resource usage or successful runtime actions.

## Runtime integration

Read [docs/runtime-api.md](docs/runtime-api.md) for the proposed contract. The runtime connection is intentionally not marked connected until the actual API and authentication method are implemented and verified.

Required backend capabilities:

- Isolated container/sandbox per application.
- Python and Node.js build/runtime support.
- Persistent background processes and restart policies.
- Build and runtime logs.
- Port allocation, reverse proxy, HTTPS and domains.
- Persistent volumes and per-app resource limits.
- CPU, memory, disk and health metrics.
- Server-side authentication and tenant isolation.

Do not execute uploaded source inside the Next.js web process. Treat all uploaded code as untrusted.

## Required environment variables

Set these in the deployment environment. Never commit real values.

| Key | Purpose |
| --- | --- |
| \`GITHUB_CLIENT_ID\` | GitHub OAuth App client ID |
| \`GITHUB_CLIENT_SECRET\` | GitHub OAuth App client secret |
| \`AUTH_SECRET\` | Random secret, at least 32 characters, used for session encryption |

The legacy Vercel adapter route remains in the codebase for compatibility, but the new dashboard does not call it. It is not the Aadi X Host runtime engine.

### GitHub OAuth App

- Homepage URL: \`https://aadi-x-host-aadi-d894.vercel.app\`
- Authorization callback URL: \`https://aadi-x-host-aadi-d894.vercel.app/api/github/callback\`

Only the GitHub login \`aadiuuuu-spec\` is authorized by the middleware.

## Local development

\`\`\`bash
npm install
cp .env.example .env.local
npm run dev
\`\`\`

## ZIP import limits

- 4 MB compressed upload
- 10 MB expanded content
- 50 files maximum
- Rejects path traversal, dotenv files, private keys, credential files, dependency folders and build output folders
- Creates a private GitHub repository; it does not execute uploaded scripts

## Current limitations

- Project metadata is stored in the current browser; persistent multi-device history requires a database.
- Runtime deployment, live logs, restart/stop, domains and metrics require your hosting API.
- Build settings and environment-variable values are currently draft UI state and are not sent to a host.
- The runtime endpoint field is a placeholder until a secure server-side adapter is implemented.
- The dashboard does not claim that an app is deployed until your runtime reports the result.

## Security

- OAuth tokens are stored in an encrypted, HttpOnly, Secure-in-production cookie.
- Only the owner account can pass the middleware gate.
- Provider/runtime credentials must remain server-side.
- Uploaded ZIP contents are validated and never executed by the dashboard.
- Runtime workloads must be isolated from each other and from the control panel.
