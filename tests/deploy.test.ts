import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  PRODUCTION_CONFIRMATION,
  PRODUCTION_DEPLOY_REQUIREMENTS,
  TEST_DEPLOY_REQUIREMENTS,
  applyDeployBindings,
  assertDeployWorkflows,
  assertProductionDeploy,
  formatSkip,
  missingNames,
  testDeploySummary,
  type BindingOverrides,
} from '../scripts/deploy-config'

const toml = readFileSync(new URL('../apps/api/wrangler.toml', import.meta.url), 'utf8')
const workflows = {
  test: readFileSync(new URL('../.github/workflows/deploy-test.yml', import.meta.url), 'utf8'),
  production: readFileSync(new URL('../.github/workflows/deploy-production.yml', import.meta.url), 'utf8'),
  ci: readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'),
}

const now = new Date('2026-12-17T20:00:00Z')
const present = Object.fromEntries(
  [...TEST_DEPLOY_REQUIREMENTS, ...PRODUCTION_DEPLOY_REQUIREMENTS, 'PRODUCTION_DATABASE_URL'].map((name) => [name, true]),
)

const overrides: BindingOverrides = {
  hyperdriveId: 'abcdef0123456789abcdef0123456789',
  hyperdriveCachedId: '0123456789abcdef0123456789abcdef',
  r2Bucket: 'swums-objects-test',
}

describe('test deploy gate', () => {
  it('runs when every required setting is present', () => {
    const missing = missingNames(present, TEST_DEPLOY_REQUIREMENTS)
    expect(missing).toEqual([])
    expect(formatSkip(false)).toBe('skip=false\n')
    expect(testDeploySummary(missing)).toContain('wrangler deploy --env test')
  })

  it('skips and names CLOUDFLARE_API_TOKEN and TEST_DATABASE_URL when they are absent', () => {
    const missing = missingNames(
      { ...present, CLOUDFLARE_API_TOKEN: false, TEST_DATABASE_URL: false },
      TEST_DEPLOY_REQUIREMENTS,
    )
    expect(missing).toEqual(['CLOUDFLARE_API_TOKEN', 'TEST_DATABASE_URL'])
    expect(formatSkip(true)).toBe('skip=true\n')
    const summary = testDeploySummary(missing)
    expect(summary).toContain('Deploy to test skipped')
    expect(summary).toContain('CLOUDFLARE_API_TOKEN')
    expect(summary).toContain('TEST_DATABASE_URL')
    expect(summary).not.toContain('secret-value')
  })
})

describe('production deploy gate', () => {
  it('deploys the Worker without migrations when the confirmation phrase matches', () => {
    expect(() =>
      assertProductionDeploy({
        applyMigrations: false,
        confirmProduction: PRODUCTION_CONFIRMATION,
        confirmBackup: undefined,
        now,
        present: { ...present, PRODUCTION_DATABASE_URL: false },
      }),
    ).not.toThrow()
  })

  it('refuses a manual run without the confirmation phrase or the Cloudflare token', () => {
    expect(() =>
      assertProductionDeploy({
        applyMigrations: false,
        confirmProduction: 'yes',
        confirmBackup: undefined,
        now,
        present,
      }),
    ).toThrow(/deploy-production/)
    expect(() =>
      assertProductionDeploy({
        applyMigrations: false,
        confirmProduction: PRODUCTION_CONFIRMATION,
        confirmBackup: undefined,
        now,
        present: { ...present, CLOUDFLARE_API_TOKEN: false },
      }),
    ).toThrow(/CLOUDFLARE_API_TOKEN/)
  })

  it('requires a verified dump from the last 2 hours before production migrations', () => {
    expect(() =>
      assertProductionDeploy({
        applyMigrations: true,
        confirmProduction: PRODUCTION_CONFIRMATION,
        confirmBackup: '2026-12-17T16:00:00Z',
        now,
        present,
      }),
    ).toThrow(/2 hours/)

    expect(() =>
      assertProductionDeploy({
        applyMigrations: true,
        confirmProduction: PRODUCTION_CONFIRMATION,
        confirmBackup: '2026-12-17T18:00:00Z',
        now,
        present,
      }),
    ).not.toThrow()

    expect(() =>
      assertProductionDeploy({
        applyMigrations: true,
        confirmProduction: PRODUCTION_CONFIRMATION,
        confirmBackup: '2026-12-17T17:59:59Z',
        now,
        present,
      }),
    ).toThrow(/2 hours/)

    expect(() =>
      assertProductionDeploy({
        applyMigrations: true,
        confirmProduction: PRODUCTION_CONFIRMATION,
        confirmBackup: '2026-12-17T20:00:00',
        now,
        present,
      }),
    ).toThrow(/Z suffix/)

    expect(() =>
      assertProductionDeploy({
        applyMigrations: true,
        confirmProduction: PRODUCTION_CONFIRMATION,
        confirmBackup: '2026-12-17T19:30:00Z',
        now,
        present: { ...present, PRODUCTION_DATABASE_URL: false },
      }),
    ).toThrow(/PRODUCTION_DATABASE_URL/)
  })
})

describe('deploy binding substitution', () => {
  it('replaces test placeholders and leaves production placeholders in place', () => {
    const next = applyDeployBindings(toml, 'test', overrides)
    expect(next).toContain('id = "abcdef0123456789abcdef0123456789"')
    expect(next).toContain('id = "0123456789abcdef0123456789abcdef"')
    expect(next).toContain('bucket_name = "swums-objects-test"')
    expect(next).toContain('id = "00000000000000000000000000000005"')
    expect(next).toContain('bucket_name = "swums-objects-prod-placeholder"')
    expect(next).toContain('CF_ACCESS_TEAM_DOMAIN = "placeholder.cloudflareaccess.com"')
    expect(next).not.toContain('id = "00000000000000000000000000000003"')
  })

  it('rejects placeholders, shared ids, and a half-set Access pair', () => {
    expect(() =>
      applyDeployBindings(toml, 'test', { ...overrides, hyperdriveId: '00000000000000000000000000000007' }),
    ).toThrow(/placeholder/)
    expect(() => applyDeployBindings(toml, 'test', { ...overrides, r2Bucket: 'swums-objects-test-placeholder' })).toThrow(
      /placeholder/,
    )
    const prepared = toml.replace(
      'id = "00000000000000000000000000000005"',
      'id = "abcdef0123456789abcdef0123456789"',
    )
    expect(() => applyDeployBindings(prepared, 'test', overrides)).toThrow(/another environment/)
    expect(() =>
      applyDeployBindings(toml, 'production', {
        ...overrides,
        r2Bucket: 'swums-objects-prod',
        accessTeamDomain: 'swums.cloudflareaccess.com',
      }),
    ).toThrow(/both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD/)
  })

  it('substitutes Access settings only in the target environment', () => {
    const next = applyDeployBindings(toml, 'production', {
      hyperdriveId: 'fedcba9876543210fedcba9876543210',
      hyperdriveCachedId: '11111111111111111111111111111111',
      r2Bucket: 'swums-objects-prod',
      accessTeamDomain: 'swums.cloudflareaccess.com',
      accessAud: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    })
    expect(next).toContain('CF_ACCESS_TEAM_DOMAIN = "swums.cloudflareaccess.com"')
    expect(next).toContain('CF_ACCESS_AUD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"')
    expect(next).toContain('CF_ACCESS_AUD = "0000000000000000000000000000000b"')
    expect(next).toContain('workers_dev = false')
    expect(next).toContain('preview_urls = false')
  })
})

describe('deploy workflows', () => {
  it('accepts the committed workflows', () => {
    expect(() => assertDeployWorkflows(workflows)).not.toThrow()
  })

  it('rejects an automatic production deploy', () => {
    const bad = workflows.production.replace(
      'on:\n  workflow_dispatch:',
      'on:\n  push:\n    branches:\n      - main\n  workflow_dispatch:',
    )
    expect(() => assertDeployWorkflows({ ...workflows, production: bad })).toThrow(/must not run on push/)
  })
})
