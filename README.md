# Aadi X Host

Private owner-only hosting control panel. Built with Next.js, TypeScript and Tailwind CSS.

## Features in this foundation

- Owner-only gate restricted to GitHub account `aadiuuuu-spec`.
- GitHub OAuth with encrypted HttpOnly session cookie.
- Private/public repository listing and import into the dashboard.
- ZIP intake into a newly created private GitHub repository.
- ZIP path validation, size/file-count limits, and secret/build-folder exclusions.
- Framework manifest detection API.
- Railway GraphQL runtime deployment adapter for GitHub-backed persistent services.\n- ZIP imports automatically request a Railway deployment after creating the private GitHub repository.
- Health endpoint and deployment history API.

## Required environment variables

Set these in Vercel Project → Settings → Environment Variables. Never commit real values.

| Key | Purpose |
| --- | --- |
| `GITHUB_CLIENT_ID` | GitHub OAuth App client ID |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App client secret |
| `AUTH_SECRET` | Random secret, at least 32 characters, used for AES-GCM session encryption |
| `VERCEL_TOKEN` | Optional Vercel API token for project deployment actions |
| `VERCEL_TEAM_ID` | Vercel team scope (already documented in `.env.example`) |

### GitHub OAuth App

Create an OAuth App in GitHub Developer Settings with:
- Homepage URL: `https://aadi-x-host-aadi-d894.vercel.app`
- Authorization callback URL: `https://aadi-x-host-aadi-d894.vercel.app/api/github/callback`

Only the GitHub login `aadiuuuu-spec` is authorized by the middleware.

## Local development

```bash
npm install
cp .env.example .env.local
npm run dev
```

## ZIP import limits

- 4 MB compressed upload
- 10 MB expanded content
- 50 files maximum
- Rejects path traversal, dot-env files, private keys, credentials files, dependency folders, and build output folders
- Creates a private GitHub repository; does not run uploaded scripts

## Deployment support and honest limitations

- Vercel Git deployment adapter supports Git-linked website projects. The Vercel GitHub App must have access to each repository.
- The Vercel API token is optional at build time but required for the Deploy action.
- Vercel is not a general-purpose always-on worker host. Long-running Telegram/music bots need a worker-capable provider and may not fit free-tier quotas.
- Project list is currently browser-local. Persistent multi-device project storage, environment-variable editor, provider logs, and ZIP-to-provider isolated builds require a database/build service connection.
- The app does not claim that a project is deployed until a provider reports a deployment result.

## Security

- OAuth tokens are stored in an encrypted, HttpOnly, Secure-in-production cookie.
- Only the owner account can pass the middleware gate.
- Provider credentials are read only on the server.
- Untrusted ZIP contents are never executed by the dashboard.
