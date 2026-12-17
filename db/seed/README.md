# Seed and fixtures (B1.05)

Deterministic synthetic data for local development, CI, and dry runs. **Zero real resident data.**

## What it loads (Schema A)

- 50 synthetic customers / properties / accounts (`SYN-01` … `SYN-50`)
- 50 meters and open assignments (the reader route)
- Opening + November + December approved readings
- GN 2703 published tariffs (domestic used at launch; multi-dwelling, commercial, institution loaded for later)
- Launch `billing_settings` (due day 15, reminders 12/15, late fee day 16, KSh 150)
- Staff roles: ADMIN, BILLING_CLERK, SUPPORT, MANAGER, and **one READER**

Golden tariff numbers live in `golden/gn2703.ts` for unit tests and the seeder.

## Commands

```sh
# After migrate
export DATABASE_URL=postgresql://swums@127.0.0.1:5432/swums
pnpm db:migrate
pnpm db:seed

# Optional fixed seed (default 20261205)
pnpm db:seed -- --seed 20261205
```

Re-running `pnpm db:seed` is idempotent: it clears prior `SYN-*` / `@example.invalid` rows, then inserts again.

## Schema B

Money-core tables (ledger, payments, invoices) arrive in B1.08. Add `schema-b/` that reuses `buildSchemaADataset()` ids — do not regenerate account keys.

## Guards

- Refuses `ENVIRONMENT=production` or `NODE_ENV=production`.
- The test-only as-of clock (`apps/api/src/clock`) is separate; production wrangler config must not expose override vars (`pnpm check:clock`).
