/**
 * B3.06 — Masked 50-account dry-run & rehearsal.
 *
 * Pure fixture assertions always run. The end-to-end in-process rehearsal runs
 * against real Postgres when DATABASE_URL is set (CI), so `pnpm check` verifies
 * the Phase 1 masked dry-run on every PR.
 *
 * Invariants: INV-01, INV-12, INV-13, INV-15, INV-16, INV-17, INV-18, INV-19, INV-21
 */
import { describe, expect, it } from 'vitest'
import {
  assertFixtureIsFullySynthetic,
  buildMaskedFiftyAccountFixture,
  MULTI_ACCOUNT_PHONE,
  MULTI_ACCOUNT_PRIMARY,
  MULTI_ACCOUNT_SECONDARY,
  REHEARSAL_ACCOUNT_COUNT,
  REHEARSAL_DEFAULT_SEED,
  syntheticRehearsalPhone,
} from '../scripts/rehearsal/fixture'
import { buildReport, reportToJson, reportToMarkdown } from '../scripts/rehearsal/report'
import { runMaskedDryRunRehearsal } from '../scripts/rehearsal/runner'

const baseUrl = process.env.DATABASE_URL

describe('B3.06 masked 50-account fixture', () => {
  it('builds a deterministic synthetic 50-account batch (zero/arrears/credit, D5, D7)', () => {
    const a = buildMaskedFiftyAccountFixture(REHEARSAL_DEFAULT_SEED)
    const b = buildMaskedFiftyAccountFixture(REHEARSAL_DEFAULT_SEED)
    assertFixtureIsFullySynthetic(a)
    expect(a.csv).toBe(b.csv)
    expect(a.rows).toHaveLength(REHEARSAL_ACCOUNT_COUNT)
    expect(a.rows.map((r) => r.openingBalanceKind)).toEqual(
      expect.arrayContaining(['zero', 'arrears', 'credit']),
    )
    expect(a.rows.every((r) => /^\d+\.\d{3}$/.test(r.openingReadingM3))).toBe(true)
    expect(a.rows.every((r) => /^\d+\.\d{3}$/.test(r.roundReadingM3))).toBe(true)
    expect(syntheticRehearsalPhone(1)).toBe('+254700000001')
    expect(syntheticRehearsalPhone(50)).toBe('+254700000050')
    expect(a.multiAccount).toEqual({
      primary: MULTI_ACCOUNT_PRIMARY,
      secondary: MULTI_ACCOUNT_SECONDARY,
      phone: MULTI_ACCOUNT_PHONE,
    })
    const multi = a.rows.filter((r) => r.multiAccountGroup)
    expect(multi).toHaveLength(2)
    expect(multi.every((r) => r.phone === MULTI_ACCOUNT_PHONE)).toBe(true)
    expect(a.csv).toContain('account_number,customer_name,phone')
    expect(a.csv).toContain('DRY-01')
    expect(a.csv).toContain('DRY-50')
    expect(a.csv).not.toMatch(/password|sk_live|eyJ[a-zA-Z0-9_-]+\./)
  })

  it('formats pass/fail JSON + Markdown reports without PII leaks', () => {
    const report = buildReport({
      mode: 'in-process',
      seed: REHEARSAL_DEFAULT_SEED,
      accountCount: 50,
      billingPeriod: '2026-12',
      steps: [{ id: 'import', title: 'Import', status: 'pass' }],
      defects: [],
      now: new Date('2027-01-02T00:00:00Z'),
    })
    expect(report.overall).toBe('pass')
    expect(report.assertions.zeroLedgerDefects).toBe(true)
    const md = reportToMarkdown(report)
    const json = reportToJson(report)
    expect(md).toContain('Overall: **PASS**')
    expect(json).toContain('"overall": "pass"')
    expect(md).not.toMatch(/\+2547\d{8}/) // report itself stays free of phone numbers
  })
})

describe.skipIf(!baseUrl)('B3.06 masked dry-run end-to-end (Postgres)', () => {
  it(
    'runs the Phase 1 lifecycle rehearsal with zero ledger/allocation/invoice/ingestion defects',
    async () => {
      const result = await runMaskedDryRunRehearsal({
        databaseUrl: baseUrl!,
        ephemeral: true,
        seed: REHEARSAL_DEFAULT_SEED,
        mode: 'in-process',
      })

      expect(result.fixture.accountCount).toBe(50)
      expect(result.report.steps.length).toBeGreaterThanOrEqual(8)

      const failed = result.report.steps.filter((s) => s.status === 'fail')
      if (failed.length > 0 || result.report.defects.length > 0) {
        // Surface structured detail for CI logs without dumping secrets.
        console.error(
          JSON.stringify(
            {
              failed_steps: failed,
              defects: result.report.defects,
              assertions: result.report.assertions,
            },
            null,
            2,
          ),
        )
      }

      expect(result.report.assertions.zeroLedgerDefects).toBe(true)
      expect(result.report.assertions.zeroAllocationDefects).toBe(true)
      expect(result.report.assertions.zeroInvoiceDefects).toBe(true)
      expect(result.report.assertions.zeroIngestionDefects).toBe(true)
      expect(result.report.overall).toBe('pass')
      expect(failed).toEqual([])
    },
    300_000,
  )
})
