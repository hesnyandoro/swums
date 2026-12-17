# Environments and deploy pipeline

B1.04. This repository is public. Git holds placeholders only: no API tokens, no Cloudflare account ids, no real Hyperdrive ids, no real bucket names, and no resident data. Live values live in GitHub environment settings and in Cloudflare, and the deploy workflows substitute the resource ids on the runner after `pnpm check`.

Three environments never share data or secrets (spec §5.6, build plan Section 4).

| | Local | Test (deployed) | Production |
| --- | --- | --- | --- |
| Worker | `wrangler dev`, script `swums-api`. Not deployed by CI. | `swums-api-test`, auto-deploy when `main` updates | `swums-prod`, manual deploy. `workers_dev = false`, `preview_urls = false` |
| Database | Docker Postgres `postgres:15.8` (`compose.yaml`) | Neon free, masked or synthetic data only | Supabase Free project `swums-prod`, Frankfurt (`eu-central-1`), via Hyperdrive. Data API off |
| Payments | `PAYMENTS_MODE=mock` | `daraja-sandbox` | `phase1-stub`. Live Paybill and Till start in Phase 2 |
| SMS | `mock` | `mock`. Live Africa's Talking only for an exit test, not this standing config | `mock`. Live only for an exit test |
| Auth | Fake `CustomerAuth`. Optional Supabase CLI stack for hook work | Cloudflare Access. No Supabase Auth. `CUSTOMER_AUTH_ADAPTER=fake` | Cloudflare Access. `CUSTOMER_AUTH_ADAPTER=supabase`. `RESIDENT_SIGNIN_ENABLED=false` until Phase 2 |
| Resident data | Never | Never | Never in Phase 1. `REAL_RESIDENT_DATA=false` |

`AS_OF_CLOCK_ENABLED` is `true` on local and test and `false` on production. `pnpm check:queues` fails the build if that production value changes. The runtime override from B1.05 is separate: `ALLOW_AS_OF_CLOCK` plus `AS_OF`, `CLOCK_AS_OF`, or `AS_OF_DATE`. Those keys are not in the committed config, and `pnpm check:clock` fails if any of them appear under `[env.production]`.

Known differences to expect (spec §5.6): Supabase-only roles and extensions, the IPv6 direct host, and pause behaviour. Those are checked on production, not on Neon or Docker. Record `SHOW server_version` in the day-1 section below before changing the pinned image.

## What is isolated

The Worker code always uses the same binding names. Wrangler points them at different resources per environment.

| Binding | Local | Test | Production |
| --- | --- | --- | --- |
| Worker script | `swums-api` | `swums-api-test` | `swums-prod` |
| `HYPERDRIVE` | placeholder `…0001`, caching off, Docker URL | placeholder `…0003` | placeholder `…0005` |
| `HYPERDRIVE_CACHED` | placeholder `…0002` | placeholder `…0004` | placeholder `…0006` |
| `OBJECTS` (R2) | `swums-objects-local-placeholder` | `swums-objects-test-placeholder` | `swums-objects-prod-placeholder` |
| `MPESA_INBOX` | `mpesa-inbox-local` | `mpesa-inbox-test` | `mpesa-inbox` |
| Dead-letter queue | `mpesa-inbox-local-dlq` | `mpesa-inbox-test-dlq` | `mpesa-inbox-dlq` |
| `ASSETS` | `apps/web/dist` | same build output, uploaded to the test Worker | same build output, uploaded to the production Worker |

`HYPERDRIVE` is the uncached configuration: balances, payments, invoices, and anything read after a write. `HYPERDRIVE_CACHED` is only for dashboards and reports. Caching is a flag on the Hyperdrive configuration, not a key in `wrangler.toml`. Each configuration's origin connection limit is 10, so two configurations stay near 20 connections and leave room for `migrator` and `backup_ro` (spec §5.4).

Queue consumers use `max_retries = 100`, `max_batch_size = 10`, `max_concurrency = 2`, and the environment's own dead-letter queue (INV-03, spec §5.3). Retention is 14 days (1,209,600 seconds) and is not a consumer key. `apps/api/queue-policy.json` lists the command. The Workers Free plan caps retention at 24 hours; 14 days needs the Workers paid plan.

Local queue names are for `wrangler dev` only. Do not create them in Cloudflare. Do not run `wrangler deploy` without `--env`. That would publish the top-level script.

The static site is the Vite build at `apps/web/dist`. `html_handling` is `auto-trailing-slash` and `not_found_handling` is `none`, so `/admin/` and `/read/` serve their own `index.html`, and paths that are not files (including `/health`, `/portal/*`, `/hooks/*`, `/cb/*`, and `/s/*`) fall through to the Worker. A client-side route under `/admin` or `/read` that has no file yet needs a later fallback to that section's `index.html`.

## GitHub environments

Create two environments in the repository settings. Names are exact.

| Environment | Who runs it | Protection |
| --- | --- | --- |
| `test` | `.github/workflows/deploy-test.yml` on every push to `main`, and `workflow_dispatch` | No required reviewers. Reviewers would block the auto-deploy |
| `production` | `.github/workflows/deploy-production.yml`, `workflow_dispatch` only | Required reviewer before the job starts. Do this before the first production run |

Both jobs use a concurrency group (`deploy-test`, `deploy-production`) with `cancel-in-progress: false`, so a second deploy waits. Both refuse any ref other than `main`. Pull requests do not deploy.

Until the test settings below are all non-empty, the test workflow runs `pnpm check`, writes a step summary that lists the missing names, and exits green. It does not call Wrangler. A manual production run with any required value missing fails and names the missing settings. It does not skip.

`pnpm check` includes the web build. The deploy job builds `apps/web` again immediately before `wrangler deploy`, because the Worker uploads `apps/web/dist`.

## GitHub environment secrets

Secrets are per environment. Do not create repository-level copies of the database URLs.

| Secret | Environment | What it is |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | test, production | Token that can deploy Workers and manage Hyperdrive, Queues, and R2. Not a committed account id |
| `CLOUDFLARE_ACCOUNT_ID` | test, production | Account id. Wrangler reads this env var. Never put it in `wrangler.toml` |
| `TEST_DATABASE_URL` | test | Neon **owner** URL, SSL required. Bootstrap runs as this user, then `SET ROLE migrator` |
| `TEST_DATABASE_MIGRATOR_URL` | test | Optional. Direct `migrator` URL after `ALTER ROLE migrator PASSWORD` |
| `PRODUCTION_DATABASE_URL` | production | Supabase **session pooler**, port **5432**, user `postgres.<project-ref>`. GitHub runners have no IPv6. Not the direct host, and not port 6543 |
| `PRODUCTION_DATABASE_MIGRATOR_URL` | production | Optional direct `migrator` URL on that same pooler |

`BACKUP_DATABASE_URL` is reserved for B1.09 (the `backup_ro` role, session pooler, port 5432). The age private key is never stored in GitHub or Cloudflare. The restore drill's read-only R2 token stays in the operator's password manager (spec §9.3, §10).

The Worker does not use these URLs. It uses Hyperdrive. Hyperdrive's origin user is `app_rw`.

## GitHub environment variables

Variables are not secrets, and they still must not be committed. The test job only sees the `test` environment's variables.

| Variable | Environment | What it is |
| --- | --- | --- |
| `TEST_HYPERDRIVE_ID` | test | Id of the caching-disabled Hyperdrive config |
| `TEST_HYPERDRIVE_CACHED_ID` | test | Id of the cached Hyperdrive config |
| `TEST_R2_BUCKET` | test | Real bucket name, for example `swums-objects-test` |
| `PRODUCTION_HYPERDRIVE_ID` | production | Caching-disabled config for `swums-prod` |
| `PRODUCTION_HYPERDRIVE_CACHED_ID` | production | Cached config. Must differ from the uncached id and from both test ids |
| `PRODUCTION_R2_BUCKET` | production | Real bucket name, for example `swums-objects-prod`. Not the test bucket |
| `CF_ACCESS_TEAM_DOMAIN` | test, production | Optional `<team>.cloudflareaccess.com`. If unset, the committed placeholder is deployed |
| `CF_ACCESS_AUD` | test, production | Optional audience tag of the Access application. Set both Access variables or neither |

Empty means "not configured". A placeholder string in a variable is rejected so a deploy cannot pretend the real resource exists.

## Worker secrets

These are `wrangler secret put`, per environment, never `[vars]` and never git. The skeleton deploy does not read them. Do not create a Supabase service-role secret (spec §9.3).

```sh
pnpm --dir apps/api exec wrangler secret put DARAJA_CONSUMER_KEY --env test
pnpm --dir apps/api exec wrangler secret put DARAJA_CONSUMER_SECRET --env test
pnpm --dir apps/api exec wrangler secret put DARAJA_PASSKEY --env test
pnpm --dir apps/api exec wrangler secret put CALLBACK_PATH_TOKEN --env test
pnpm --dir apps/api exec wrangler secret put AT_API_KEY --env test
pnpm --dir apps/api exec wrangler secret put SUPABASE_SMS_HOOK_SECRET --env test
pnpm --dir apps/api exec wrangler secret put SUPABASE_BEFORE_USER_CREATED_SECRET --env test
```

Repeat with `--env production` and different values. Test and production use different Daraja apps. If the project still verifies Supabase JWTs with the legacy shared secret, that secret is also `wrangler secret put` under the name the auth item chooses. Prefer the JWKS endpoint, which is public.

`CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` stay variables, not secrets. They are not credentials. The audience is visible inside every Access JWT.

## Database roles

| Role | Who uses it | Privileges |
| --- | --- | --- |
| owner (`swums` locally, Neon owner, Supabase `postgres`) | Bootstrap only | Creates `migrator`, `app_rw`, and `backup_ro`. No password is stored in git |
| `migrator` | CI and the deploy workflows | DDL. Owns SWUMS tables. The runner checks `current_user` is `migrator` |
| `app_rw` | Worker, through Hyperdrive | DML. No DDL. No UPDATE or DELETE on ledger, allocation, invoice, or audit tables |
| `backup_ro` | Nightly `pg_dump` (B1.09) | `pg_read_all_data` |

Bootstrap creates the roles without passwords. A `LOGIN` role with no password cannot sign in over password auth. After the first bootstrap, set passwords from a secret store and put `app_rw` into Hyperdrive only:

```sql
ALTER ROLE migrator PASSWORD '<from the secret store>';
ALTER ROLE app_rw PASSWORD '<from the secret store>';
ALTER ROLE backup_ro PASSWORD '<from the secret store>';
```

Do not run that SQL from a file in git.

## Migrations

Forward-only SQL. The Worker never runs DDL. Test deploys apply migrations automatically. Production applies them only when the operator sets `apply_migrations` and attests a verified dump from the last 2 hours (build plan Section 4; the same window as the billing dump-gate). The workflow checks the timestamp the operator types. It does not read R2. B1.09 owns the dump itself. Do not turn `apply_migrations` on until that dump exists.

```sh
# Local, CI, and Neon test. Runs bootstrap, migrations, and grants. Not the Supabase set.
DATABASE_ADMIN_URL='<owner url>' DATABASE_MIGRATOR_URL='<optional migrator url>' pnpm db:migrate

# Production only.
DATABASE_ADMIN_URL='<session pooler url>' DATABASE_MIGRATOR_URL='<optional migrator url>' pnpm db:migrate --target supabase
```

When `DATABASE_MIGRATOR_URL` is unset, the admin connection runs `SET ROLE migrator`. On Neon and Supabase the owner can do that. The Supabase target also runs `db/supabase/`, which revokes Data API privileges from `anon` and `authenticated`. Neon must not run that set.

There is no down migration. Rolling back a schema change means restoring a dump, then re-running the role and grant scripts (spec §10 R3).

### Worker rollback

This rolls back the Worker script only. It does not restore Postgres.

```sh
pnpm --dir apps/api exec wrangler rollback --env test
pnpm --dir apps/api exec wrangler rollback --env production
```

### Database restore

B1.09 adds `scripts/restore-drill` and `docs/restore.md`. Until those exist, follow spec §10.1–§10.2 by hand:

1. Download the chosen `.dump.age` and its SHA-256 from the backup bucket. Verify the hash. Decrypt with the offline age key. The private key never goes to GitHub or Cloudflare.
2. `pg_restore --no-owner --no-privileges --clean --if-exists` into a throwaway Docker Postgres of the pinned major version, or, in a real disaster, into a new Supabase project through the session pooler.
3. Re-run `pnpm db:migrate` (and `--target supabase` on Supabase). Set new passwords for `app_rw`, `migrator`, and `backup_ro`.
4. Disaster only: `wrangler hyperdrive update <id>` to the restored project, and update Worker secrets. Drills skip this step.
5. Compare ledger counts and sums with `manifest.json` (spec §10 R5).

The backup bucket is not the `OBJECTS` bucket. Dumps go to a separate EU bucket in B1.09.

## Cloudflare Access

One Access application per environment, so the Worker has one `CF_ACCESS_AUD`. Put both staff and reader paths on that application. The cookie is same-origin: the application hostname is the Worker hostname, and `/read/api/*` receives the `CF_Authorization` cookie. Do not put an Access service token in the portal, staff, or reader pages.

Protected paths:

- `/admin` and `/admin/*`
- `/read` and `/read/*`

Leave these paths off the application. They stay public:

- `/portal` and `/portal/*` (resident Supabase token, when sign-in is on)
- `/hooks/*` (Supabase Send SMS and Before User Created)
- `/cb/*` (Daraja and delivery reports)
- `/s/*` (signed link)
- `/health`

Policy: an allow list of named emails, one-time PIN or Google. Unknown emails are denied again by `staff_users` once that check exists (B1.10). Set the reader session duration to one month, the longest Access allows (spec §9.1). The service worker may serve the reader shell from cache with no network; Access applies only to network requests.

Production has no `workers.dev` URL and no preview URL, so Access is on the real hostname only. Test may use `workers.dev` until a hostname exists. Put the test Access application on that hostname before any non-synthetic data is loaded.

Dashboard path: Zero Trust → Access → Applications. Copy the team domain (`<team>.cloudflareaccess.com`) and the application audience tag into the GitHub variables. Do not commit them. The config guard rejects any committed team domain other than `placeholder.cloudflareaccess.com`.

## Observability

`[observability]` is enabled. Workers Logs must not record request bodies, full phone numbers, or ID numbers (spec §9.3). `[placement]` is smart so a request with several queries pays one long hop to the database region.

## Day-1 Postgres version

Not recorded yet. `swums-prod` does not exist, and this repo has no live credentials.

| Check | Result |
| --- | --- |
| `SHOW server_version` | Pending. Run it on `swums-prod` the day the project exists |
| `SELECT extname, extversion FROM pg_extension ORDER BY 1` | Pending. This repo creates `btree_gist` only |
| Local and CI image | `postgres:15.8` (`compose.yaml`, `.github/workflows/ci.yml`) |

If the production major version is not 15, change the image tag, the CI service, and `MIN_SERVER_VERSION_NUM` in `scripts/migration-runner.ts` together. Use a `pg_dump` client at least as new as the server (spec §5.6).

## Local development

```sh
docker compose up -d
export DATABASE_URL=postgresql://swums@127.0.0.1:5432/swums
pnpm db:migrate
pnpm --filter @swums/web build
pnpm --dir apps/api exec wrangler dev
```

`wrangler dev` uses the Docker connection string and simulates `mpesa-inbox-local`. It does not talk to Neon or Supabase.

## Live provisioning checklist

Do these once Cloudflare and Supabase are connected. Nothing here belongs in git. Add the GitHub environment `test` with no required reviewers, and `production` with a required reviewer, before the first production dispatch.

1. Create a Cloudflare API token that can edit Workers, Hyperdrive, Queues, and R2. Store `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as secrets on both GitHub environments.

2. Create the Neon test project on Postgres 15 (change this if step 4 shows another major). No resident data. Store the owner URL as `TEST_DATABASE_URL`.

3. Create the Supabase project `swums-prod` in `eu-central-1`, in its own organisation. Turn the Data API off. Confirm Auth sign-in still works with the Data API off when B2.05 runs. Store the session-pooler URL (port 5432, user `postgres.<project-ref>`) as `PRODUCTION_DATABASE_URL`.

4. Record the version, then paste it into the day-1 table:

   ```sh
   psql "$PRODUCTION_DATABASE_URL" -c 'SHOW server_version' -c 'SELECT extname, extversion FROM pg_extension ORDER BY 1'
   ```

5. Apply roles and schema. The owner URL is enough for the first run.

   ```sh
   DATABASE_ADMIN_URL="$TEST_DATABASE_URL" pnpm db:migrate
   DATABASE_ADMIN_URL="$PRODUCTION_DATABASE_URL" pnpm db:migrate --target supabase
   ```

   Then set the three role passwords with `ALTER ROLE` from the secret store. Optional: store the migrator URLs as `TEST_DATABASE_MIGRATOR_URL` and `PRODUCTION_DATABASE_MIGRATOR_URL`.

6. Create Hyperdrive configurations. The connection string is `app_rw` and must not be printed or committed. Production prefers the direct host `db.<project-ref>.supabase.co` port 5432. If that IPv6 host is unreachable, point the same configuration at the session pooler and change nothing else (spec §5.4). Use `sslmode=verify-full` once connectivity works.

   ```sh
   pnpm --dir apps/api exec wrangler hyperdrive create swums-test-uncached \
     --connection-string "$TEST_APP_RW_URL" --caching-disabled
   pnpm --dir apps/api exec wrangler hyperdrive update <TEST_HYPERDRIVE_ID> --origin-connection-limit=10

   pnpm --dir apps/api exec wrangler hyperdrive create swums-test-cached \
     --connection-string "$TEST_APP_RW_URL"
   pnpm --dir apps/api exec wrangler hyperdrive update <TEST_HYPERDRIVE_CACHED_ID> --origin-connection-limit=10
   ```

   Repeat for `swums-prod-uncached` and `swums-prod-cached` with the production `app_rw` URL. Put the four ids in the GitHub variables. The two ids inside one environment must differ, and test must not reuse a production id.

7. Create R2 buckets and store the names in `TEST_R2_BUCKET` and `PRODUCTION_R2_BUCKET`.

   ```sh
   pnpm --dir apps/api exec wrangler r2 bucket create swums-objects-test
   pnpm --dir apps/api exec wrangler r2 bucket create swums-objects-prod
   ```

   The backup bucket is a third bucket, EU jurisdiction, created in B1.09. Do not point `OBJECTS` at it.

8. Create queues. Create each dead-letter queue first. Then set 14-day retention. This fails on the Workers Free plan; the paid plan is required for 1,209,600 seconds (spec §5.3).

   ```sh
   pnpm --dir apps/api exec wrangler queues create mpesa-inbox-dlq
   pnpm --dir apps/api exec wrangler queues create mpesa-inbox
   pnpm --dir apps/api exec wrangler queues create mpesa-inbox-test-dlq
   pnpm --dir apps/api exec wrangler queues create mpesa-inbox-test
   pnpm --dir apps/api exec wrangler queues update mpesa-inbox --message-retention-period-secs 1209600
   pnpm --dir apps/api exec wrangler queues update mpesa-inbox-dlq --message-retention-period-secs 1209600
   pnpm --dir apps/api exec wrangler queues update mpesa-inbox-test --message-retention-period-secs 1209600
   pnpm --dir apps/api exec wrangler queues update mpesa-inbox-test-dlq --message-retention-period-secs 1209600
   ```

9. Create the Access applications as described above. Set `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` on each GitHub environment when the applications exist.

10. Push to `main`, or run **Deploy test** from the Actions tab. The job migrates Neon as `migrator` and runs `wrangler deploy --env test`. Confirm `/health` returns `{"status":"ok"}`.

11. Production, only from the Actions tab, branch `main`, after a reviewer approves the `production` environment. Type `deploy-production`. Leave `apply_migrations` false until B1.09 has a verified dump. To migrate, set `apply_migrations` true and set `confirm_backup` to the dump's UTC time, for example `2026-12-17T18:30:00Z`. The time must be within the last two hours. The job then runs `pnpm db:migrate --target supabase` and `wrangler deploy --env production`.

Worker rollback commands are in the section above. A failed migration is a restore, not a down file.
