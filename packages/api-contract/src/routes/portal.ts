import { createRoute, z } from '@hono/zod-openapi'
import {
  AccountNumberSchema,
  KenyaMsisdnInputSchema,
  PageQuerySchema,
  UuidSchema,
  pageOf,
} from '../common'
import {
  accountExample,
  customerExample,
  ids,
  invoiceExample,
  invoiceSummaryExample,
  paymentExample,
  paymentIntentExample,
} from '../examples'
import { LedgerMoneySchema, WholeShillingsSchema } from '../money'
import {
  AccountSchema,
  CustomerSchema,
  InvoiceSchema,
  InvoiceSummarySchema,
  PaymentIntentSchema,
  ReceiptSchema,
  UsageRowSchema,
} from '../resources'
import { conflict, customerErrors, error, json, jsonBody, notFound, pdf, responses, security } from '../responses'

const tags = ['portal']

const AccountParamsSchema = z.object({ accountId: UuidSchema })

export const PortalMeSchema = z
  .object({
    customer: CustomerSchema,
    accounts: z.array(AccountSchema),
  })
  .openapi('PortalMe')

export const PortalDashboardSchema = z
  .object({
    account_id: UuidSchema,
    balance: LedgerMoneySchema,
    last_payment: ReceiptSchema.nullable(),
    usage: z.array(UsageRowSchema),
  })
  .openapi('PortalDashboard')

const receiptExample = {
  payment_id: paymentExample.id,
  amount_kes: paymentExample.amount_kes,
  method: paymentExample.method,
  transaction_ref: paymentExample.transaction_ref,
  paid_at: paymentExample.paid_at,
  status: paymentExample.status,
}

const meExample = { customer: customerExample, accounts: [accountExample] }

export const getPortalMeRoute = createRoute({
  method: 'get',
  path: '/portal/me',
  operationId: 'getPortalMe',
  summary: 'The linked customer and their accounts. NOT_LINKED means show the link-account step.',
  tags,
  'x-swums-owner': 'B3.01',
  security: security.customer,
  responses: responses(
    { 200: json(PortalMeSchema, 'Linked customer.', meExample) },
    customerErrors,
  ),
})

export const updatePortalProfileRoute = createRoute({
  method: 'patch',
  path: '/portal/me',
  operationId: 'updatePortalProfile',
  summary: 'Profile update. The sign-in phone is changed only by an admin (spec §9.1).',
  tags,
  'x-swums-owner': 'B3.01',
  security: security.customer,
  request: {
    body: jsonBody(z.object({ email: z.email().nullable() }).openapi('UpdateProfileBody'), {
      email: 'resident.a@example.com',
    }),
  },
  responses: responses(
    { 200: json(PortalMeSchema, 'Updated.', meExample) },
    customerErrors,
  ),
})

const UnlinkResultSchema = z
  .object({
    unlinked: z.boolean(),
  })
  .openapi('UnlinkResult')

export const unlinkPortalAccountRoute = createRoute({
  method: 'post',
  path: '/portal/unlink',
  operationId: 'unlinkPortalAccount',
  summary:
    'Unlink this sign-in from its customer. Sets unlinked_at and does not delete the Auth user (spec §9.1, INV-16). The same bearer then fails /portal/* with NOT_LINKED.',
  tags,
  'x-swums-owner': 'B3.01',
  security: security.customer,
  responses: responses(
    { 200: json(UnlinkResultSchema, 'Unlinked.', { unlinked: true }) },
    customerErrors,
  ),
})

export const linkPortalAccountRoute = createRoute({
  method: 'post',
  path: '/portal/link',
  operationId: 'linkPortalAccount',
  summary:
    'Link the signed-in phone to its Customer with the account number on the bill. Call only after signOut({scope:"others"}) succeeds, then refresh the session (spec §9.1, INV-16).',
  tags,
  'x-swums-owner': 'B3.01',
  security: security.customer,
  request: {
    body: jsonBody(z.object({ account_number: AccountNumberSchema }).openapi('LinkAccountBody'), { account_number: 'H12' }),
  },
  responses: responses(
    {
      200: json(
        PortalMeSchema.extend({ linked_at: z.iso.datetime({ offset: true }) }).openapi('LinkResult'),
        'Linked.',
        { ...meExample, linked_at: '2027-01-14T09:00:00.512+03:00' },
      ),
      429: error('RATE_LIMITED: too many link attempts.'),
    },
    notFound,
    conflict('ALREADY_LINKED: this sign-in already has an active link.'),
    customerErrors,
  ),
})

export const listPortalAccountsRoute = createRoute({
  method: 'get',
  path: '/portal/accounts',
  operationId: 'listPortalAccounts',
  summary: 'Accounts of the signed-in customer (account switcher, spec §2.1).',
  tags,
  'x-swums-owner': 'B3.01',
  security: security.customer,
  responses: responses(
    { 200: json(z.array(AccountSchema), 'Accounts.', [accountExample]) },
    customerErrors,
  ),
})

export const getPortalDashboardRoute = createRoute({
  method: 'get',
  path: '/portal/accounts/{accountId}/dashboard',
  operationId: 'getPortalDashboard',
  summary: 'Balance, last payment and usage table. Online only: never show a cached balance next to Pay.',
  tags,
  'x-swums-owner': 'B3.01',
  security: security.customer,
  request: { params: AccountParamsSchema },
  responses: responses(
    {
      200: json(PortalDashboardSchema, 'Dashboard.', {
        account_id: ids.account,
        balance: '3370.00',
        last_payment: receiptExample,
        usage: [
          { billing_period: '2026-12', usage_m3: '25.000', invoice_id: ids.invoice },
          { billing_period: '2026-11', usage_m3: '22.500', invoice_id: null },
        ],
      }),
    },
    notFound,
    customerErrors,
  ),
})

export const listPortalInvoicesRoute = createRoute({
  method: 'get',
  path: '/portal/accounts/{accountId}/invoices',
  operationId: 'listPortalInvoices',
  summary: 'Posted invoices, newest first.',
  tags,
  'x-swums-owner': 'B3.01',
  security: security.customer,
  request: { params: AccountParamsSchema, query: PageQuerySchema },
  responses: responses(
    {
      200: json(pageOf(InvoiceSummarySchema, 'InvoiceSummaryPage'), 'Invoices.', {
        items: [invoiceSummaryExample],
        next_cursor: null,
      }),
    },
    notFound,
    customerErrors,
  ),
})

export const getPortalInvoiceRoute = createRoute({
  method: 'get',
  path: '/portal/accounts/{accountId}/invoices/{invoiceId}',
  operationId: 'getPortalInvoice',
  summary: 'Invoice with its lines (one WATER line per 25th-to-25th slice, ROUNDING line).',
  tags,
  'x-swums-owner': 'B3.01',
  security: security.customer,
  request: { params: AccountParamsSchema.extend({ invoiceId: UuidSchema }) },
  responses: responses(
    { 200: json(InvoiceSchema, 'Invoice.', invoiceExample) },
    notFound,
    customerErrors,
  ),
})

export const getPortalInvoicePdfRoute = createRoute({
  method: 'get',
  path: '/portal/accounts/{accountId}/invoices/{invoiceId}/pdf',
  operationId: 'getPortalInvoicePdf',
  summary: 'Invoice PDF from R2.',
  tags,
  'x-swums-owner': 'B3.01',
  security: security.customer,
  request: { params: AccountParamsSchema.extend({ invoiceId: UuidSchema }) },
  responses: responses(
    { 200: pdf('The invoice PDF.') },
    notFound,
    customerErrors,
  ),
})

export const listPortalPaymentsRoute = createRoute({
  method: 'get',
  path: '/portal/accounts/{accountId}/payments',
  operationId: 'listPortalPayments',
  summary: 'Payment and receipt history.',
  tags,
  'x-swums-owner': 'B3.01',
  security: security.customer,
  request: { params: AccountParamsSchema, query: PageQuerySchema },
  responses: responses(
    {
      200: json(pageOf(ReceiptSchema, 'ReceiptPage'), 'Receipts.', { items: [receiptExample], next_cursor: null }),
    },
    notFound,
    customerErrors,
  ),
})

export const createStkPushRoute = createRoute({
  method: 'post',
  path: '/portal/accounts/{accountId}/stk-push',
  operationId: 'createStkPush',
  summary:
    'Start an M-Pesa STK Push. Intent is created before Daraja; poll the intent (spec §5.3). D6: custom/partial amounts and any valid Kenyan phone are allowed; callback mismatches against the intent stay INTENT_MISMATCH.',
  tags,
  'x-swums-owner': 'B1.16',
  security: security.customer,
  request: {
    params: AccountParamsSchema,
    body: jsonBody(
      z
        .object({
          amount_kes: WholeShillingsSchema.openapi({
            description: 'Whole shillings to charge. D6: may be a custom or partial amount (must be > 0).',
          }),
          phone: KenyaMsisdnInputSchema.optional().openapi({
            description:
              'Phone that receives the PIN prompt (D6: any valid Kenyan MSISDN). Defaults to the verified sign-in phone.',
          }),
        })
        .refine((body) => body.amount_kes !== '0', {
          message: 'amount_kes must be greater than 0',
          path: ['amount_kes'],
        })
        .openapi('StkPushBody'),
      { amount_kes: '500', phone: '0712345678' },
    ),
  },
  responses: responses(
    {
      202: json(PaymentIntentSchema, 'Intent created; the phone shows the PIN prompt.', paymentIntentExample),
      429: error('RATE_LIMITED: wait for the current prompt.'),
    },
    notFound,
    customerErrors,
  ),
})

export const getPortalPaymentIntentRoute = createRoute({
  method: 'get',
  path: '/portal/payment-intents/{intentId}',
  operationId: 'getPortalPaymentIntent',
  summary: '"Confirmed" only when the intent has a payment_id; SUCCESS without one is "confirming".',
  tags,
  'x-swums-owner': 'B1.16',
  security: security.customer,
  request: { params: z.object({ intentId: UuidSchema }) },
  responses: responses(
    { 200: json(PaymentIntentSchema, 'Intent status.', paymentIntentExample) },
    notFound,
    customerErrors,
  ),
})

export const portalRoutes = [
  getPortalMeRoute,
  updatePortalProfileRoute,
  unlinkPortalAccountRoute,
  linkPortalAccountRoute,
  listPortalAccountsRoute,
  getPortalDashboardRoute,
  listPortalInvoicesRoute,
  getPortalInvoiceRoute,
  getPortalInvoicePdfRoute,
  listPortalPaymentsRoute,
  createStkPushRoute,
  getPortalPaymentIntentRoute,
] as const
