import { parseArgs } from 'node:util'
import pg from 'pg'
import {
  DEFAULT_SEED,
  applySchemaADataset,
  assertSeedEnvironmentAllowed,
  buildSchemaADataset,
} from '../db/seed/index'

const usage = `Usage: pnpm db:seed [--seed <number>]

  Seeds local/test Postgres with deterministic synthetic Schema A data
  (50 accounts, 1 reader, GN 2703 tariffs, billing settings). Never runs
  when ENVIRONMENT or NODE_ENV is production.

  DATABASE_URL   Postgres URL (required). Prefer app_rw or the local swums role.`

const { values } = parseArgs({
  options: {
    seed: { type: 'string', default: String(DEFAULT_SEED) },
    help: { type: 'boolean', default: false },
  },
})

if (values.help) {
  console.log(usage)
  process.exit(0)
}

assertSeedEnvironmentAllowed(process.env)

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  console.error('db:seed: DATABASE_URL is required\n' + usage)
  process.exit(2)
}

const seed = Number(values.seed)
if (!Number.isInteger(seed) || seed < 0) {
  console.error(`db:seed: --seed must be a non-negative integer (got ${values.seed})`)
  process.exit(2)
}

const dataset = buildSchemaADataset(seed)
const client = new pg.Client({ connectionString: databaseUrl })

try {
  await client.connect()
  const report = await applySchemaADataset(client, dataset)
  console.log(
    `db:seed: seed=${report.seed} accounts=${report.accounts} customers=${report.customers} ` +
      `meters=${report.meters} readings=${report.readings} tariffs=${report.tariffs} ` +
      `staff=${report.staffUsers} billing_settings=${report.billingSettings}`,
  )
} catch (error) {
  console.error(`db:seed: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
} finally {
  await client.end()
}
