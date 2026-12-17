# Migrations

Forward-only plain SQL. No ORM. The Worker does not run DDL. Do not edit a migration after it has been applied: add a new file.

## Layout

| Directory | Connection | Tracked | Purpose |
| --- | --- | --- | --- |
| `db/bootstrap/` | admin | no | Roles (`migrator`, `app_rw`, `backup_ro`), schema privileges, extensions. Idempotent; re-run after every restore. |
| `db/migrations/` | `migrator` | yes | Schema A (and later Schema B). Applied once; history in `swums_meta.schema_migrations`. |
| `db/grants/` | `migrator` | no | Complete `app_rw` table privileges. Re-applied every run. |
| `db/supabase/` | admin | no | Supabase-only: revoke Data API roles. Only with `--target supabase`. |

## Commands

```sh
# Local / CI (Docker Postgres or compose.yaml)
DATABASE_URL=postgresql://swums@127.0.0.1:5432/swums pnpm db:migrate

# After a restore or when roles already exist with a password
DATABASE_ADMIN_URL=… DATABASE_MIGRATOR_URL=… pnpm db:migrate

# Production / Supabase
pnpm db:migrate --target supabase
```

When `DATABASE_MIGRATOR_URL` is unset, the admin connection runs `SET ROLE migrator` (local trust auth only).

Pinned image: `postgres:15.8` (see `compose.yaml` and `.github/workflows/ci.yml`).
