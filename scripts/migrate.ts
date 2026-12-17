import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { SET_ORDER, defaultSets, runMigrations, type SetName, type Target } from './migration-runner'

const usage = `Usage: pnpm db:migrate [--target local|supabase] [--sets bootstrap,migrations,grants,supabase] [--expect-up-to-date]

  DATABASE_ADMIN_URL     superuser or database owner (falls back to DATABASE_URL); bootstrap and supabase sets
  DATABASE_MIGRATOR_URL  the migrator role; when unset, the admin connection runs SET ROLE migrator`

const { values } = parseArgs({
  options: {
    target: { type: 'string', default: 'local' },
    sets: { type: 'string' },
    'expect-up-to-date': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
})

if (values.help) {
  console.log(usage)
  process.exit(0)
}

const target = values.target
if (target !== 'local' && target !== 'supabase') {
  console.error(`db:migrate: unknown target '${target}'\n${usage}`)
  process.exit(2)
}

let sets: SetName[] = defaultSets(target as Target)
if (values.sets) {
  const requested = values.sets.split(',').map((name) => name.trim())
  const unknown = requested.filter((name) => !SET_ORDER.includes(name as SetName))
  if (unknown.length > 0) {
    console.error(`db:migrate: unknown set(s) ${unknown.join(', ')}\n${usage}`)
    process.exit(2)
  }
  sets = requested as SetName[]
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../db')

try {
  const report = await runMigrations({
    root,
    sets,
    adminUrl: process.env.DATABASE_ADMIN_URL || process.env.DATABASE_URL || undefined,
    migratorUrl: process.env.DATABASE_MIGRATOR_URL || undefined,
    log: (line) => console.log(`db:migrate: ${line}`),
  })
  console.log(
    `db:migrate: ${report.applied.length} applied, ${report.alreadyApplied.length} already applied, ` +
      `${report.reapplied.length} idempotent files run (target ${target}; sets ${sets.join(', ')})`,
  )
  if (values['expect-up-to-date'] && report.applied.length > 0) {
    console.error(`db:migrate: expected no pending migrations but applied ${report.applied.join(', ')}`)
    process.exit(1)
  }
} catch (error) {
  console.error(`db:migrate: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
