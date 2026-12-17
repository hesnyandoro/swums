import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  PRODUCTION_DEPLOY_REQUIREMENTS,
  TEST_DEPLOY_REQUIREMENTS,
  applyDeployBindings,
  assertProductionDeploy,
  formatSkip,
  missingNames,
  testDeploySummary,
  type BindingOverrides,
  type DeployTarget,
} from './deploy-config'

const command = process.argv[2]
const target = process.argv[3]

if (command === 'gate-test') {
  const missing = missingNames(presence(TEST_DEPLOY_REQUIREMENTS), TEST_DEPLOY_REQUIREMENTS)
  writeSummary('Test deploy', testDeploySummary(missing))
  process.stdout.write(formatSkip(missing.length > 0))
} else if (command === 'gate-production') {
  try {
    assertProductionDeploy({
      applyMigrations: process.env.DEPLOY_APPLY_MIGRATIONS === 'true',
      confirmProduction: process.env.DEPLOY_CONFIRM_PRODUCTION ?? '',
      confirmBackup: process.env.DEPLOY_CONFIRM_BACKUP,
      now: new Date(),
      present: {
        ...presence(PRODUCTION_DEPLOY_REQUIREMENTS),
        PRODUCTION_DATABASE_URL: nonempty(process.env.PRODUCTION_DATABASE_URL),
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    writeSummary('Production deploy', message)
    console.error(message)
    process.exit(1)
  }
  writeSummary(
    'Production deploy',
    process.env.DEPLOY_APPLY_MIGRATIONS === 'true'
      ? 'Preflight passed. Migrations run as the migrator role, then the Worker deploys with `wrangler deploy --env production`.'
      : 'Preflight passed. Migrations stay off. The Worker deploys with `wrangler deploy --env production`.',
  )
  console.error('gate-production: ok')
} else if (command === 'apply-bindings') {
  if (target !== 'test' && target !== 'production') {
    console.error('apply-bindings: expected test or production')
    process.exit(2)
  }
  try {
    const path = resolve('apps/api/wrangler.toml')
    const toml = readFileSync(path, 'utf8')
    const next = applyDeployBindings(toml, target, overridesFromEnv(target))
    writeFileSync(path, next)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(message)
    process.exit(1)
  }
  console.error(`apply-bindings: substituted resource ids for ${target} in the runner workspace`)
} else {
  console.error('usage: deploy-preflight.ts gate-test | gate-production | apply-bindings <test|production>')
  process.exit(2)
}

function presence(names: readonly string[]): Record<string, boolean> {
  return Object.fromEntries(names.map((name) => [name, nonempty(process.env[name])]))
}

function nonempty(value: string | undefined): boolean {
  return Boolean(value && value.trim().length > 0)
}

function overridesFromEnv(target: DeployTarget): BindingOverrides {
  const prefix = target === 'test' ? 'TEST' : 'PRODUCTION'
  return {
    hyperdriveId: required(`${prefix}_HYPERDRIVE_ID`),
    hyperdriveCachedId: required(`${prefix}_HYPERDRIVE_CACHED_ID`),
    r2Bucket: required(`${prefix}_R2_BUCKET`),
    accessTeamDomain: process.env.CF_ACCESS_TEAM_DOMAIN,
    accessAud: process.env.CF_ACCESS_AUD,
  }
}

function required(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Refusing substitution: ${name} is empty.`)
  }
  return value
}

function writeSummary(title: string, body: string): void {
  const path = process.env.GITHUB_STEP_SUMMARY
  if (!path) return
  appendFileSync(path, `## ${title}\n\n${body}\n`)
}
