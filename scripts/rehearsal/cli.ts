/**
 * B3.06 CLI: generate masked 50-account fixture CSV and run the dry-run rehearsal.
 *
 *   pnpm rehearsal:fixture
 *   pnpm rehearsal:dry-run
 *   BASE_URL=… STAFF_ACCESS_TOKEN=… pnpm rehearsal:dry-run -- --http
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { assertSeedEnvironmentAllowed } from '../../db/seed/index'
import {
  assertFixtureIsFullySynthetic,
  buildMaskedFiftyAccountFixture,
  REHEARSAL_DEFAULT_SEED,
} from './fixture'
import { runMaskedDryRunRehearsal } from './runner'

const usage = `Usage:
  pnpm rehearsal:fixture [--seed N] [--out path]
  pnpm rehearsal:dry-run [--seed N] [--out-dir path] [--http] [--keep-db]

  Environment:
    DATABASE_URL          Postgres URL (required for in-process dry-run)
    BASE_URL              Staging/test Worker base URL (HTTP mode)
    STAFF_ACCESS_TOKEN    Cloudflare Access JWT (HTTP mode; never commit)

  Synthetic phones only (+254700000001…050). Refuses production.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seed: { type: 'string', default: String(REHEARSAL_DEFAULT_SEED) },
    out: { type: 'string' },
    'out-dir': { type: 'string', default: 'artifacts/rehearsal' },
    http: { type: 'boolean', default: false },
    'keep-db': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
})

if (values.help) {
  console.log(usage)
  process.exit(0)
}

assertSeedEnvironmentAllowed(process.env)

const seed = Number(values.seed)
if (!Number.isInteger(seed) || seed < 0) {
  console.error(`rehearsal: --seed must be a non-negative integer (got ${values.seed})`)
  process.exit(2)
}

const command = positionals[0] ?? 'dry-run'

if (command === 'fixture') {
  const fixture = buildMaskedFiftyAccountFixture(seed)
  assertFixtureIsFullySynthetic(fixture)
  const out = values.out ?? join(values['out-dir']!, 'masked-50-accounts.csv')
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, fixture.csv, 'utf8')
  console.log(
    `rehearsal:fixture wrote ${out} (accounts=${fixture.accountCount} seed=${fixture.seed} multi=${fixture.multiAccount.primary}+${fixture.multiAccount.secondary})`,
  )
  process.exit(0)
}

if (command !== 'dry-run') {
  console.error(`rehearsal: unknown command '${command}'\n${usage}`)
  process.exit(2)
}

const databaseUrl = process.env.DATABASE_URL
const httpMode = values.http === true || Boolean(process.env.BASE_URL)

if (!httpMode && !databaseUrl) {
  console.error('rehearsal:dry-run: DATABASE_URL is required for in-process mode\n' + usage)
  process.exit(2)
}

const result = await runMaskedDryRunRehearsal({
  databaseUrl: databaseUrl ?? 'postgresql://unused',
  ephemeral: values['keep-db'] !== true,
  seed,
  mode: httpMode ? 'http' : 'in-process',
  baseUrl: process.env.BASE_URL,
  staffAccessToken: process.env.STAFF_ACCESS_TOKEN,
})

const outDir = values['out-dir']!
mkdirSync(outDir, { recursive: true })
const jsonPath = join(outDir, 'rehearsal-report.json')
const mdPath = join(outDir, 'rehearsal-report.md')
const csvPath = join(outDir, 'masked-50-accounts.csv')
writeFileSync(jsonPath, result.json, 'utf8')
writeFileSync(mdPath, result.markdown, 'utf8')
writeFileSync(csvPath, result.fixture.csv, 'utf8')

console.log(
  `rehearsal:dry-run overall=${result.report.overall} steps=${result.report.steps.length} defects=${result.report.defects.length}`,
)
console.log(`  report: ${jsonPath}`)
console.log(`  markdown: ${mdPath}`)
console.log(`  fixture: ${csvPath}`)

process.exit(result.report.overall === 'pass' ? 0 : 1)
