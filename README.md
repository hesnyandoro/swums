# SWUMS

Syokimau water utility management: billing, M-Pesa payments, meter readings, and the resident portal. Phase 1 is in development. This repository is **public**, so it must not contain secrets, tokens, keys, or real resident data.

`blueprint.md` on `main` is kept as-is.

## Layout

| Path | Package | What it is |
| --- | --- | --- |
| `packages/api-contract` | `@swums/api-contract` | Zod OpenAPI health route, shared types, typed Hono client, committed `openapi.json` |
| `apps/api` | `@swums/api` | Cloudflare Worker + Hono skeleton (`wrangler.toml`, queue policy) |
| `apps/web` | `@swums/web` | React + Vite + Tailwind. Three entries: `/` portal (online only), `/admin` staff, `/read` reader. Shared components live in `apps/web/src/ui`. `pnpm --filter @swums/web dev` also serves `/dev/` (component gallery); that page is not a production build input. |
| `db/` | | Forward-only SQL: bootstrap, migrations, grants, and a Supabase-only set. Runner: `pnpm db:migrate` |
| `db/seed/` | | Deterministic synthetic Schema A fixtures (`pnpm db:seed`). Zero real resident data |
| `apps/api/src/clock/` | | Test-only as-of clock with production guard (`pnpm check:clock`) |
| `tests/invariants.md` | | `INV-01`..`INV-21` traceability catalog |

The reader entry is the only one that registers a Workbox service worker, and only with scope `/read/`. Design tokens live in `apps/web/src/tokens.css`; Tailwind's theme references those variables. Local API mocks (contract MSW handlers): `VITE_API_MOCKS=true pnpm --filter @swums/web dev`.

## Prerequisites

Node.js 22, pnpm 9.15.9 (`corepack enable`), and Docker when you want Postgres. CI and `compose.yaml` use `postgres:15.8`. Without `DATABASE_URL`, Postgres tests skip.

## Checks

```sh
pnpm install
pnpm check
```

`pnpm check` runs typecheck, lint, unit tests, OpenAPI sync, the queue config guard, the as-of clock production guard, invariant traceability, the web build, and the branch-name check. pnpm reserves the `ci` script name, so this repo does not use `pnpm ci`.

With Postgres (for example `docker compose up -d`):

```sh
export DATABASE_URL=postgresql://swums@127.0.0.1:5432/swums
pnpm db:migrate
pnpm db:seed
pnpm test
```

Regenerate the OpenAPI document after a contract change:

```sh
pnpm --filter @swums/api-contract check:openapi -- --write
```

Workflow, commit messages, and pull requests: [CONTRIBUTING.md](CONTRIBUTING.md).

Environments, GitHub Actions deploys, migrations, and the live provisioning checklist: [docs/environments.md](docs/environments.md).
