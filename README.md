# Aadi X Host

Personal deployment dashboard foundation built with Next.js, TypeScript and Tailwind CSS.

## Local development

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Current status

The initial dashboard UI is scaffolded. GitHub OAuth, secure ZIP ingestion, provider adapters, persistent project storage, deployment execution, logs, and health monitoring are not connected yet. UI labels do not imply live deployment functionality.

## Architecture principles

- Keep provider credentials server-side and encrypt stored secrets.
- Never execute untrusted ZIP build scripts inside the dashboard control plane.
- Import ZIP sources into isolated build infrastructure before deployment.
- Detect framework and runtime from repository manifests, then require confirmation for ambiguous start commands.
- Free provider tiers have quotas and may sleep or pause; always-on workers are not guaranteed to be free.
