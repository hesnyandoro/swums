import {
  SPEC_NAMED_ERROR_CODES,
  ERROR_CODES,
  ErrorEnvelopeSchema,
  LedgerMoneySchema,
  PaymentStatusSchema,
  PrincipalSchema,
  ReadingStatusSchema,
  WholeShillingsSchema,
  contractRoutes,
  createApiClient,
  createContractApp,
  createMockHandlers,
  frontendRoutes,
  healthImplementation,
  listContractRoutes,
  listUnimplementedRoutes,
  renderOpenApiDocument,
  serverOnlyRoutes,
} from '@swums/api-contract'
import { authHookImplementations } from '../apps/api/src/modules/auth'
import { dlrImplementations } from '../apps/api/src/modules/notifications'
import { callbackImplementations } from '../apps/api/src/modules/payments'
import { adminB303Implementations } from '../apps/api/src/routes/admin-b303'
import { adminBillingRunImplementations } from '../apps/api/src/routes/admin-billing-runs'
import { adminCorrectionImplementations } from '../apps/api/src/routes/admin-corrections'
import { adminLateFeeImplementations } from '../apps/api/src/routes/admin-late-fees'
import { adminNotificationImplementations } from '../apps/api/src/routes/admin-notifications'
import { adminPaymentImplementations } from '../apps/api/src/routes/admin-payments'
import { adminStatementImplementations } from '../apps/api/src/routes/admin-statements'
import { deadLetterImplementations } from '../apps/api/src/routes/dead-letters'
import { meImplementations } from '../apps/api/src/routes/me'
import { readingsImplementations } from '../apps/api/src/routes/readings'
import { signedLinkImplementations } from '../apps/api/src/routes/signed-link'
import { stkPushImplementations } from '../apps/api/src/routes/stk-push'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const landedImplementations = [
  ...meImplementations,
  ...callbackImplementations,
  ...dlrImplementations,
  ...deadLetterImplementations,
  ...adminPaymentImplementations,
  ...adminCorrectionImplementations,
  ...adminNotificationImplementations,
  ...adminStatementImplementations,
  ...stkPushImplementations,
  ...readingsImplementations,
  ...adminBillingRunImplementations,
  ...adminLateFeeImplementations,
  ...adminB303Implementations,
  ...authHookImplementations,
  ...signedLinkImplementations,
]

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
  })

  it('covers every route group in openapi.json', () => {
    const document = JSON.parse(renderOpenApiDocument()) as { paths: Record<string, unknown> }
    const paths = Object.keys(document.paths)
    expect(paths).toContain('/health')
    expect(paths.some((path) => path.startsWith('/read/api/'))).toBe(true)
    expect(paths.some((path) => path.startsWith('/portal/'))).toBe(true)
    expect(paths.some((path) => path.startsWith('/admin/'))).toBe(true)
    expect(paths.some((path) => path.startsWith('/s/'))).toBe(true)
    expect(paths.some((path) => path.startsWith('/hooks/'))).toBe(true)
    expect(paths.some((path) => path.startsWith('/cb/'))).toBe(true)
  })
})

describe('501 stubs for unimplemented routes', () => {
  it('lists every contract route that is not yet implemented', () => {
    const unimplemented = listUnimplementedRoutes(landedImplementations)
    expect(unimplemented.length).toBeGreaterThan(0)
    expect(unimplemented.every((route) => route.operationId && route.owner && route.path)).toBe(true)
    // Health, B1.10 me, B1.12 callbacks, B1.14 dead letters, B1.15 payments ops,
    // B1.17 corrections, B2.01 readings, B2.02 notifications, and B2.04 statements
    // are implemented.
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getHealth')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getAdminMe')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getReaderMe')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('postDarajaC2b')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('postDarajaStk')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listDeadLetters')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('replayDeadLetter')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('dismissDeadLetter')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listPayments')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('assignPayment')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('dismissPayment')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createManualPayment')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createPaymentCorrection')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createCreditNote')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createDebitNote')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('waiveLateFee')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createStkPush')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getPortalPaymentIntent')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listStatements')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('importStatement')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getReconciliation')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getReaderRoute')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('submitReading')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listReaderReadings')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createReadingPhotoUpload')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listAdminReadings')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('reviewReading')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createAdminReading')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('importReadings')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listNotifications')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createManualNotices')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('deliveryReport')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('sendSmsHook')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('beforeUserCreatedHook')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('customAccessTokenHook')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listBillingRuns')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createBillingRun')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getBillingRun')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listBillingRunItems')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('calculateBillingRun')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('approveBillingRun')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('postBillingRun')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('cancelBillingRun')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listAdminInvoices')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getAdminInvoice')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('dispatchBillingRun')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getSignedLinkPage')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getSignedLinkBalance')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getSignedLinkPdf')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('runLateFeeJob')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listLateFees')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('setInvoiceNoLateFee')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listDisconnections')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getAdminDashboard')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listCustomers')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createCustomer')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getCustomer')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('updateCustomer')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createCustomerDataRights')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listAccounts')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createAccount')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getAccount')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listMeters')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createMeter')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('assignMeter')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('createMeterSwap')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listTariffs')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getTariff')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('publishTariff')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('getBillingSettings')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('updateBillingSettings')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('listApprovals')
    expect(unimplemented.map((route) => route.operationId)).not.toContain('decideApproval')
    // Snapshot of the clean list for later items to tick off.
    expect(unimplemented.map((route) => `${route.method} ${route.path} (${route.owner})`).sort()).toMatchInlineSnapshot(`
      [
        "GET /admin/accounts/{accountId}/ledger (B1.11)",
        "GET /admin/imports/accounts/template (B3.04)",
        "GET /admin/reports/{report} (B3.02)",
        "GET /admin/reports/{report}/csv (B3.02)",
        "GET /portal/accounts (B3.01)",
        "GET /portal/accounts/{accountId}/dashboard (B3.01)",
        "GET /portal/accounts/{accountId}/invoices (B3.01)",
        "GET /portal/accounts/{accountId}/invoices/{invoiceId} (B3.01)",
        "GET /portal/accounts/{accountId}/invoices/{invoiceId}/pdf (B3.01)",
        "GET /portal/accounts/{accountId}/payments (B3.01)",
        "GET /portal/me (B3.01)",
        "PATCH /portal/me (B3.01)",
        "POST /admin/imports/accounts/confirm (B3.04)",
        "POST /admin/imports/accounts/preview (B3.04)",
        "POST /portal/link (B3.01)",
      ]
    `)
  })

  it('answers 501 with NOT_IMPLEMENTED for every unimplemented route', async () => {
    const app = createContractApp()
    const unimplemented = listUnimplementedRoutes()
    expect(unimplemented.length).toBe(listContractRoutes().length - 1)

    for (const route of unimplemented) {
      const path = route.path
        .replace('{accountId}', '20000000-0000-4000-8000-000000000001')
        .replace('{invoiceId}', '60000000-0000-4000-8000-000000000001')
        .replace('{intentId}', 'a0000000-0000-4000-8000-000000000001')
        .replace('{readingId}', '50000000-0000-4000-8000-000000000001')
        .replace('{report}', 'collections-by-day')
        .replace('{token}', 'example-path-token-not-a-real-secret')
        .replace('{id}', '10000000-0000-4000-8000-000000000001')
      const response = await app.request(`http://127.0.0.1${path}`, { method: route.method })
      expect(response.status, `${route.method} ${route.path}`).toBe(501)
      const body = (await response.json()) as { error: { code: string; message: string } }
      expect(body.error.code).toBe('NOT_IMPLEMENTED')
      expect(body.error.message).toContain(route.operationId)
      expect(body.error.message).toContain(route.owner)
    }
  })

  it('keeps health implemented and leaves hooks/callbacks out of the frontend client surface', () => {
    expect(listUnimplementedRoutes([healthImplementation]).map((r) => r.operationId)).not.toContain('getHealth')
    expect(serverOnlyRoutes.every((route) => route.path.startsWith('/hooks/') || route.path.startsWith('/cb/'))).toBe(
      true,
    )
    expect(frontendRoutes.some((route) => route.path.startsWith('/hooks/') || route.path.startsWith('/cb/'))).toBe(
      false,
    )
    expect(contractRoutes.length).toBe(frontendRoutes.length + serverOnlyRoutes.length)
  })
})

describe('MSW mocks', () => {
  it('builds one handler per frontend route from example payloads', () => {
    const handlers = createMockHandlers({ baseUrl: 'http://127.0.0.1' })
    expect(handlers.length).toBe(frontendRoutes.length)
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
      PrincipalSchema.safeParse({ kind: 'staff', email: 'clerk@example.com', role: 'ADMIN' }).success,
    ).toBe(true)
    expect(
      PrincipalSchema.safeParse({
        kind: 'customer',
        customer_id: '00000000-0000-4000-8000-000000000001',
      }).success,
    ).toBe(true)
    expect(PrincipalSchema.safeParse({ kind: 'customer', customer_id: 'not-a-uuid' }).success).toBe(false)
    expect(PrincipalSchema.safeParse({ kind: 'staff', email: 'not-an-email', role: 'admin' }).success).toBe(false)
  })

  it('names the spec error codes and the reading and payment statuses', () => {
    expect(SPEC_NAMED_ERROR_CODES).toEqual(['PERIOD_LOCKED', 'DUPLICATE', 'INTENT_MISMATCH'])
    expect(ERROR_CODES).toEqual(expect.arrayContaining([...SPEC_NAMED_ERROR_CODES, 'NOT_IMPLEMENTED']))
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
