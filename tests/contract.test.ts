import { createApiClient, createContractApp, renderOpenApiDocument } from '@swums/api-contract'
import {
  ERROR_CODES,
  ErrorEnvelopeSchema,
  LedgerMoneySchema,
  PaymentStatusSchema,
  PrincipalSchema,
  ReadingStatusSchema,
  WholeShillingsSchema,
} from '@swums/api-contract'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('health and OpenAPI', () => {
  it('serves health through the typed client', async () => {
    const app = createContractApp()
    const client = createApiClient('http://127.0.0.1', {
      fetch: (input, init) => Promise.resolve(app.request(input, init)),
    })
    const response = await client.health.$get()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
  })

  it('matches the committed openapi.json', () => {
    const committed = readFileSync(resolve('packages/api-contract/openapi.json'), 'utf8')
    expect(renderOpenApiDocument()).toBe(committed)
    const document = JSON.parse(committed) as { paths?: Record<string, unknown> }
    expect(Object.keys(document.paths ?? {})).toEqual(['/health'])
  })
})

describe('shared types', () => {
  it('keeps money as a string', () => {
    expect(WholeShillingsSchema.safeParse('720').success).toBe(true)
    expect(WholeShillingsSchema.safeParse('787').success).toBe(true)
    expect(WholeShillingsSchema.safeParse('720.135').success).toBe(false)
    expect(WholeShillingsSchema.safeParse('787.5').success).toBe(false)
    expect(WholeShillingsSchema.safeParse(720).success).toBe(false)
    expect(LedgerMoneySchema.safeParse('720.14').success).toBe(true)
    expect(LedgerMoneySchema.safeParse('-15.00').success).toBe(true)
    expect(LedgerMoneySchema.safeParse('720.135').success).toBe(false)
    expect(LedgerMoneySchema.safeParse(720.14).success).toBe(false)
  })

  it('models Principal as staff or customer', () => {
    expect(
      PrincipalSchema.safeParse({ kind: 'staff', email: 'clerk@example.com', role: 'admin' }).success,
    ).toBe(true)
    expect(
      PrincipalSchema.safeParse({
        kind: 'customer',
        customer_id: '00000000-0000-4000-8000-000000000001',
      }).success,
    ).toBe(true)
    expect(PrincipalSchema.safeParse({ kind: 'customer', customer_id: 'not-a-uuid' }).success).toBe(false)
    expect(PrincipalSchema.safeParse({ kind: 'staff', email: 'not-an-email', role: 'admin' }).success).toBe(
      false,
    )
  })

  it('names the spec error codes and the reading and payment statuses', () => {
    expect(ERROR_CODES).toEqual(
      expect.arrayContaining(['PERIOD_LOCKED', 'DUPLICATE', 'INTENT_MISMATCH']),
    )
    expect(ReadingStatusSchema.safeParse('REREAD_REQUESTED').success).toBe(true)
    expect(ReadingStatusSchema.safeParse('CONFLICT').success).toBe(false)
    expect(PaymentStatusSchema.safeParse('UNMATCHED').success).toBe(true)
    expect(PaymentStatusSchema.safeParse('CONFIRMED').success).toBe(true)
    expect(PaymentStatusSchema.safeParse('REVERSED').success).toBe(true)
    expect(PaymentStatusSchema.safeParse('TILL').success).toBe(false)
    expect(
      ErrorEnvelopeSchema.safeParse({
        error: { code: 'PERIOD_LOCKED', message: 'Period is locked' },
      }).success,
    ).toBe(true)
  })
})
