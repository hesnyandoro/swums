import { parseTomlBlocks } from './queue-policy'

export const PRODUCTION_CONFIRMATION = 'deploy-production'
export const BACKUP_MAX_AGE_MS = 2 * 60 * 60 * 1000
export const BACKUP_FUTURE_SKEW_MS = 5 * 60 * 1000

export const TEST_DEPLOY_REQUIREMENTS = [
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'TEST_DATABASE_URL',
  'TEST_HYPERDRIVE_ID',
  'TEST_HYPERDRIVE_CACHED_ID',
  'TEST_R2_BUCKET',
] as const

export const PRODUCTION_DEPLOY_REQUIREMENTS = [
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'PRODUCTION_HYPERDRIVE_ID',
  'PRODUCTION_HYPERDRIVE_CACHED_ID',
  'PRODUCTION_R2_BUCKET',
] as const

export type DeployTarget = 'test' | 'production'

export type BindingOverrides = {
  hyperdriveId: string
  hyperdriveCachedId: string
  r2Bucket: string
  accessTeamDomain?: string
  accessAud?: string
}

const PLACEHOLDER_ID = /^0{31}[0-9a-f]$/i
const HYPERDRIVE_ID = /^[0-9a-f]{32}$/i
const BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const ACCESS_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/
const ACCESS_AUD = /^[a-f0-9]{32,64}$/i
const BACKUP_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

export function missingNames(present: Record<string, boolean>, required: readonly string[]): string[] {
  return required.filter((name) => !present[name])
}

export function testDeploySummary(missing: string[]): string {
  if (missing.length === 0) {
    return [
      'Test deploy will run.',
      '',
      'Migrations use the migrator role against the Neon test database, then the Worker deploys with `wrangler deploy --env test`.',
      'Resource ids come from GitHub environment variables and are not stored in git.',
      'Create the queues before this deploy. `TEST_DATABASE_MIGRATOR_URL` is optional; without it the admin URL runs `SET ROLE migrator`.',
    ].join('\n')
  }
  return [
    'Deploy to test skipped.',
    '',
    'Cloudflare and the Neon test database are not connected yet. This push stays green until the GitHub environment `test` has every value below.',
    '',
    'Missing:',
    ...missing.map((name) => `- \`${name}\``),
    '',
    'No deploy was attempted. See docs/environments.md.',
  ].join('\n')
}

export function formatSkip(skip: boolean): string {
  return `skip=${skip ? 'true' : 'false'}\n`
}

export function assertProductionDeploy(input: {
  applyMigrations: boolean
  confirmProduction: string
  confirmBackup: string | undefined
  now: Date
  present: Record<string, boolean>
}): void {
  if (input.confirmProduction !== PRODUCTION_CONFIRMATION) {
    throw new Error(
      `Refusing production deploy: confirm_production must be exactly "${PRODUCTION_CONFIRMATION}".`,
    )
  }
  const missing = missingNames(input.present, PRODUCTION_DEPLOY_REQUIREMENTS)
  if (input.applyMigrations && !input.present.PRODUCTION_DATABASE_URL) {
    missing.push('PRODUCTION_DATABASE_URL')
  }
  if (missing.length > 0) {
    throw new Error(
      `Refusing production deploy: missing ${missing.join(', ')}. This manual workflow does not skip. See docs/environments.md.`,
    )
  }
  if (!input.applyMigrations) return

  const stamp = input.confirmBackup?.trim() ?? ''
  if (!BACKUP_STAMP.test(stamp)) {
    throw new Error(
      'Refusing production migrations: confirm_backup must be an ISO-8601 UTC timestamp with a Z suffix, from a verified dump in the last 2 hours.',
    )
  }
  const parsed = Date.parse(stamp)
  const age = input.now.getTime() - parsed
  if (Number.isNaN(parsed) || age > BACKUP_MAX_AGE_MS || age < -BACKUP_FUTURE_SKEW_MS) {
    const ageSeconds = Number.isNaN(parsed) ? 'unknown' : String(Math.round(age / 1000))
    throw new Error(
      `Refusing production migrations: the verified dump is ${ageSeconds}s from now, which is outside the last 2 hours.`,
    )
  }
}

export function applyDeployBindings(toml: string, target: DeployTarget, overrides: BindingOverrides): string {
  const hyperdriveId = assertHyperdriveId(overrides.hyperdriveId, 'HYPERDRIVE')
  const hyperdriveCachedId = assertHyperdriveId(overrides.hyperdriveCachedId, 'HYPERDRIVE_CACHED')
  if (hyperdriveId === hyperdriveCachedId) {
    throw new Error('Refusing substitution: the two Hyperdrive ids must differ.')
  }
  const bucket = assertBucket(overrides.r2Bucket)
  const access = assertAccessPair(overrides.accessTeamDomain, overrides.accessAud)

  const otherIds = new Set(idsOutside(toml, target))
  const otherBuckets = new Set(bucketsOutside(toml, target))
  if (otherIds.has(hyperdriveId) || otherIds.has(hyperdriveCachedId)) {
    throw new Error('Refusing substitution: a Hyperdrive id is already used by another environment.')
  }
  if (otherBuckets.has(bucket)) {
    throw new Error('Refusing substitution: that R2 bucket is already used by another environment.')
  }

  const lines = toml.split('\n')
  let header = ''
  let binding = ''
  let sawUncached = false
  let sawCached = false
  let sawBucket = false
  const next = lines.map((line) => {
    const trimmed = stripInlineComment(line).trim()
    const headerMatch = /^\[{1,2}([^[\]]+)\]{1,2}$/.exec(trimmed)
    if (headerMatch) {
      header = headerMatch[1] ?? ''
      binding = ''
      return line
    }
    if (header === `env.${target}.hyperdrive`) {
      const bindingMatch = /^\s*binding\s*=\s*"([^"]+)"\s*$/.exec(trimmed)
      if (bindingMatch?.[1]) binding = bindingMatch[1]
      if (/^\s*id\s*=/.test(trimmed)) {
        if (binding !== 'HYPERDRIVE' && binding !== 'HYPERDRIVE_CACHED') {
          throw new Error(`Refusing substitution: Hyperdrive id appears before its binding in env.${target}.`)
        }
        const id = binding === 'HYPERDRIVE' ? hyperdriveId : hyperdriveCachedId
        if (binding === 'HYPERDRIVE') sawUncached = true
        else sawCached = true
        return line.replace(/=\s*".*"/, `= "${id}"`)
      }
    }
    if (header === `env.${target}.r2_buckets` && /^\s*bucket_name\s*=/.test(trimmed)) {
      sawBucket = true
      return line.replace(/=\s*".*"/, `= "${bucket}"`)
    }
    if (header === `env.${target}.vars` && access) {
      if (/^\s*CF_ACCESS_TEAM_DOMAIN\s*=/.test(trimmed)) {
        return line.replace(/=\s*".*"/, `= "${access.domain}"`)
      }
      if (/^\s*CF_ACCESS_AUD\s*=/.test(trimmed)) {
        return line.replace(/=\s*".*"/, `= "${access.aud}"`)
      }
    }
    return line
  })

  if (!sawUncached || !sawCached || !sawBucket) {
    throw new Error(`Refusing substitution: env.${target} is missing a Hyperdrive id or an R2 bucket.`)
  }
  return next.join('\n')
}

export function assertDeployWorkflows(input: { test: string; production: string; ci: string }): void {
  const testOn = triggerBlock(input.test, 'deploy-test')
  if (!testOn.includes('push:') || !testOn.includes('workflow_dispatch:') || !testOn.includes('- main')) {
    throw new Error('deploy-test must run on push to main and workflow_dispatch')
  }
  requireAll(input.test, [
    'environment: test',
    'group: deploy-test',
    'cancel-in-progress: false',
    'contents: read',
    'pnpm check',
    'pnpm db:migrate',
    'wrangler deploy --env test',
    'CLOUDFLARE_API_TOKEN',
    'TEST_DATABASE_URL',
    'gate-test',
    'apply-bindings test',
    "steps.gate.outputs.skip == 'false'",
  ])
  if (input.test.includes('--target supabase')) {
    throw new Error('deploy-test must not run the Supabase migration set against Neon')
  }
  if (input.test.includes('wrangler deploy --env production')) {
    throw new Error('deploy-test must not deploy production')
  }

  const productionOn = triggerBlock(input.production, 'deploy-production')
  if (productionOn.includes('push:') || productionOn.includes('pull_request:')) {
    throw new Error('deploy-production must not run on push or pull_request')
  }
  if (!productionOn.includes('workflow_dispatch:')) {
    throw new Error('deploy-production must run only on workflow_dispatch')
  }
  requireAll(input.production, [
    'environment: production',
    'group: deploy-production',
    'cancel-in-progress: false',
    'contents: read',
    'apply_migrations',
    'confirm_backup',
    'confirm_production',
    PRODUCTION_CONFIRMATION,
    'pnpm check',
    'pnpm db:migrate --target supabase',
    'wrangler deploy --env production',
    'CLOUDFLARE_API_TOKEN',
    'PRODUCTION_DATABASE_URL',
    'gate-production',
    'apply-bindings production',
    "github.ref != 'refs/heads/main'",
  ])
  if (input.production.includes('wrangler deploy --env test')) {
    throw new Error('deploy-production must not deploy test')
  }

  requireAll(input.ci, ['pnpm check:queues', 'pnpm test', 'pnpm check:invariants'])
  if (/wrangler deploy/.test(input.ci)) {
    throw new Error('ci.yml must not deploy')
  }

  for (const [name, source] of [
    ['deploy-test', input.test],
    ['deploy-production', input.production],
  ] as const) {
    const deploys = source.match(/wrangler deploy[^\n]*/g) ?? []
    if (deploys.length !== 1) {
      throw new Error(`${name} must contain one wrangler deploy command`)
    }
    for (const command of deploys) {
      if (!command.includes('--env test') && !command.includes('--env production')) {
        throw new Error(`${name} must pass --env to wrangler deploy`)
      }
    }
    if (/postgres(?:ql)?:\/\/[^/\s:]+:[^@\s]+@/.test(source) || /account_id\s*=/.test(source)) {
      throw new Error(`${name} must not contain a database password or account_id`)
    }
  }
}

function assertHyperdriveId(value: string, binding: string): string {
  const id = value.trim().toLowerCase()
  if (!HYPERDRIVE_ID.test(id) || PLACEHOLDER_ID.test(id)) {
    throw new Error(`Refusing substitution: ${binding} must be a real 32-character Hyperdrive id, not a placeholder.`)
  }
  return id
}

function assertBucket(value: string): string {
  const bucket = value.trim()
  if (!BUCKET_NAME.test(bucket) || bucket.includes('placeholder')) {
    throw new Error('Refusing substitution: R2 bucket name must be a real bucket, not a placeholder.')
  }
  return bucket
}

function assertAccessPair(
  domain: string | undefined,
  aud: string | undefined,
): { domain: string; aud: string } | null {
  const team = domain?.trim() ?? ''
  const audience = aud?.trim().toLowerCase() ?? ''
  if (!team && !audience) return null
  if (!team || !audience) {
    throw new Error('Refusing substitution: set both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD, or neither.')
  }
  if (!ACCESS_DOMAIN.test(team) || team.startsWith('placeholder.')) {
    throw new Error('Refusing substitution: CF_ACCESS_TEAM_DOMAIN must be a real <team>.cloudflareaccess.com host.')
  }
  if (!ACCESS_AUD.test(audience) || /^0+$/.test(audience)) {
    throw new Error('Refusing substitution: CF_ACCESS_AUD must be the Access application audience tag.')
  }
  if (/[\r\n"#]/.test(team) || /[\r\n"#]/.test(audience)) {
    throw new Error('Refusing substitution: Access values contain a character that would break wrangler.toml.')
  }
  return { domain: team, aud: audience }
}

function idsOutside(toml: string, target: DeployTarget): string[] {
  const { blocks } = parseTomlBlocks(toml)
  return blocks
    .filter((block) => block.header.endsWith('hyperdrive') && block.header !== `env.${target}.hyperdrive`)
    .map((block) => (block.values.id ?? '').toLowerCase())
    .filter((id) => id.length > 0)
}

function bucketsOutside(toml: string, target: DeployTarget): string[] {
  const { blocks } = parseTomlBlocks(toml)
  return blocks
    .filter((block) => block.header.endsWith('r2_buckets') && block.header !== `env.${target}.r2_buckets`)
    .map((block) => block.values.bucket_name ?? '')
    .filter((name) => name.length > 0)
}

function triggerBlock(yaml: string, name: string): string {
  const lines = yaml.split('\n')
  const start = lines.findIndex((line) => line === 'on:')
  if (start < 0) throw new Error(`${name} is missing on:`)
  const block: string[] = []
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.length > 0 && !line.startsWith(' ') && !line.startsWith('#') && !line.startsWith('\t')) break
    block.push(line)
  }
  return block.join('\n')
}

function requireAll(source: string, needles: string[]): void {
  for (const needle of needles) {
    if (!source.includes(needle)) {
      throw new Error(`workflow is missing ${needle}`)
    }
  }
}

function stripInlineComment(line: string): string {
  let quote: '"' | "'" | null = null
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#') return line.slice(0, index)
  }
  return line
}
