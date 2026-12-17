import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertInvariantTraceability,
  collectTaggedFiles,
  parseCatalog,
  type CatalogEntry,
} from '../scripts/invariants'

const catalogText = readFileSync(new URL('./invariants.md', import.meta.url), 'utf8')

describe('invariant traceability', () => {
  it('accepts the catalog and the tagged tests in this repo', () => {
    const catalog = parseCatalog(catalogText)
    expect(catalog.get('INV-01')?.status).toBe('implemented')
    expect(catalog.get('INV-02')?.status).toBe('implemented')
    expect(catalog.get('INV-03')?.status).toBe('implemented')
    expect(catalog.get('INV-04')?.status).toBe('implemented')
    expect(catalog.get('INV-05')?.status).toBe('implemented')
    expect(catalog.get('INV-06')?.status).toBe('implemented')
    expect(catalog.get('INV-07')?.status).toBe('implemented')
    expect(catalog.get('INV-08')?.status).toBe('implemented')
    expect(catalog.get('INV-09')?.status).toBe('implemented')
    expect(catalog.get('INV-10')?.status).toBe('implemented')
    expect(catalog.get('INV-11')?.status).toBe('implemented')
    expect(catalog.get('INV-12')?.status).toBe('implemented')
    expect(catalog.get('INV-13')?.status).toBe('implemented')
    expect(catalog.get('INV-14')?.status).toBe('implemented')
    expect(catalog.get('INV-15')?.status).toBe('implemented')
    expect(catalog.get('INV-16')?.status).toBe('implemented')
    expect(catalog.get('INV-17')?.status).toBe('implemented')
    expect(catalog.get('INV-18')?.status).toBe('implemented')
    expect(catalog.get('INV-19')?.status).toBe('implemented')
    expect(catalog.get('INV-20')?.status).toBe('implemented')
    expect(catalog.get('INV-21')?.status).toBe('implemented')
    expect(() => assertInvariantTraceability(catalog, collectTaggedFiles(process.cwd()))).not.toThrow()
  })

  it('fails when an implemented invariant has no tagged test', () => {
    const catalog = new Map<string, CatalogEntry>()
    for (let index = 1; index <= 21; index += 1) {
      const id = `INV-${String(index).padStart(2, '0')}`
      catalog.set(id, { status: 'pending', owner: 'later', summary: 'pending' })
    }
    const implemented = catalog.get('INV-09')
    if (!implemented) throw new Error('missing row')
    catalog.set('INV-09', { ...implemented, status: 'implemented' })
    expect(() => assertInvariantTraceability(catalog, [{ path: 'tests/empty.test.ts', text: 'no tags' }])).toThrow(
      /INV-09/,
    )
  })

  it('fails when a test tags an id that is not in the catalog', () => {
    const catalog = parseCatalog(catalogText)
    const unknown = `INV-${'99'}`
    expect(() =>
      assertInvariantTraceability(catalog, [
        { path: 'tests/ingestion-inv01-inv03.test.ts', text: 'INV-01 atomic ingestion INV-03 retry' },
        { path: 'tests/callbacks-inv02.test.ts', text: 'INV-02 R2-before-queue ordering' },
        { path: 'tests/queue-policy.test.ts', text: 'INV-03 queue config guard' },
        { path: 'tests/dead-letters-inv03-inv04.test.ts', text: 'INV-03 DLQ INV-04 markers' },
        { path: 'tests/schema-b.test.ts', text: 'INV-05 append-only INV-06 blocked types' },
        { path: 'tests/billing-tariff.test.ts', text: 'INV-09 golden water-charge table' },
        { path: 'tests/billing-catchup.test.ts', text: 'INV-10 golden catch-up cases' },
        { path: 'tests/ledger-allocation.test.ts', text: 'INV-07 allocation FIFO' },
        { path: 'tests/corrections-b117.test.ts', text: 'INV-07 moves INV-08 waiver' },
        { path: 'tests/notifications-b202.test.ts', text: 'INV-15 outbox idempotency' },
        { path: 'tests/dlr-inv14.test.ts', text: 'INV-14 delivered_at stamped by DLR handler' },
        { path: 'tests/auth-iat.test.ts', text: 'INV-16 pure iat check' },
        { path: 'tests/auth-principal.test.ts', text: 'INV-17 principals never cross' },
        { path: 'tests/auth-hooks-b205.test.ts', text: 'INV-16 / INV-17 end-to-end' },
        { path: 'tests/reconciliation-inv13.test.ts', text: 'INV-13 Paybill reconciliation scope' },
        { path: 'tests/readings-inv19.test.ts', text: 'INV-19 Idempotency-Key readings' },
        { path: 'tests/billing-run-inv18.test.ts', text: 'INV-18 billing run dump-gate' },
        { path: 'tests/b2-09-late-fees-disconnection.test.ts', text: 'INV-11 INV-12 INV-20 late fees' },
        { path: 'tests/b2-10-alerts-consistency-cleanup.test.ts', text: 'INV-04 cleanup INV-21 ledger consistency' },
        { path: 'tests/extra.test.ts', text: `it('${unknown}', () => {})` },
      ]),
    ).toThrow(/missing from tests\/invariants.md/)
  })
})
