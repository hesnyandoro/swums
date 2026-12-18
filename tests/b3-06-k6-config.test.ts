/**
 * B3.06 — k6 config/structure unit tests (no k6 binary required for pnpm check).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  assertLoadTestConfig,
  buildK6Thresholds,
  resolveLoadTestConfig,
  SCENARIO_THRESHOLDS,
} from '../load-tests/thresholds.js'

const loadRoot = fileURLToPath(new URL('../load-tests', import.meta.url))

describe('B3.06 k6 load-test config', () => {
  it('defines the four SWUMS traffic scenarios with p95 and error-rate budgets', () => {
    expect(Object.keys(SCENARIO_THRESHOLDS).sort()).toEqual([
      'admin_reports',
      'mpesa_callback_burst',
      'portal_reads',
      'reader_sync_batch',
    ])
    expect(SCENARIO_THRESHOLDS.reader_sync_batch.p95).toBeLessThanOrEqual(800)
    expect(SCENARIO_THRESHOLDS.mpesa_callback_burst.p95).toBeLessThanOrEqual(1000)
    expect(SCENARIO_THRESHOLDS.portal_reads.errorRate).toBeLessThanOrEqual(0.01)
  })

  it('builds k6 thresholds without embedding secrets', () => {
    const thresholds = buildK6Thresholds()
    expect(thresholds.checks).toEqual(['rate>0.99'])
    expect(thresholds['http_req_duration{scenario:reader_sync_batch}']).toContain('p(95)<800')
    expect(thresholds['http_req_failed{scenario:mpesa_callback_burst}']).toContain('rate<0.01')
    const blob = JSON.stringify(thresholds)
    expect(blob).not.toMatch(/Bearer |eyJ|sk_live|password/i)
  })

  it('reads BASE_URL and tokens only from the environment', () => {
    expect(() => resolveLoadTestConfig({})).not.toThrow()
    const missing = resolveLoadTestConfig({})
    expect(missing.baseUrl).toBe('')
    expect(() => assertLoadTestConfig(missing)).toThrow(/BASE_URL/)

    const cfg = resolveLoadTestConfig({
      BASE_URL: 'https://test.example/',
      STAFF_ACCESS_TOKEN: 'test-token-not-real',
    })
    expect(cfg.baseUrl).toBe('https://test.example')
    expect(cfg.staffAccessToken).toBe('test-token-not-real')
    expect(() => assertLoadTestConfig(cfg)).not.toThrow()
  })

  it('ships a k6 script and README that document env-only credentials', () => {
    const script = readFileSync(`${loadRoot}/swums-load.js`, 'utf8')
    const readme = readFileSync(`${loadRoot}/README.md`, 'utf8')
    expect(script).toContain('__ENV.BASE_URL')
    expect(script).toContain('STAFF_ACCESS_TOKEN')
    expect(script).not.toMatch(/cf-access-jwt-assertion':\s*'eyJ/)
    expect(readme).toContain('BASE_URL')
    expect(readme).toContain('Never hardcode secrets')
  })
})
