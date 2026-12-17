import { createRoute, z } from '@hono/zod-openapi'
import { exampleSignedLinkToken, invoiceExample } from '../examples'
import { LedgerMoneySchema, WholeShillingsSchema } from '../money'
import { error, html, json, pdf, responses, security } from '../responses'

const tags = ['signed-link']

export const SignedLinkBalanceSchema = z
  .object({
    account_number: z.string(),
    balance: LedgerMoneySchema,
    due_date: z.string().nullable(),
    total_amount_kes: WholeShillingsSchema.nullable(),
    invoice_number: z.string().nullable(),
  })
  .openapi('SignedLinkBalance')

const TokenParams = z.object({
  token: z.string().min(16).openapi({
    description: 'Signed opaque token, valid 30 days. Example only; never a real token.',
    example: exampleSignedLinkToken,
  }),
})

const balanceExample = {
  account_number: 'H12',
  balance: '3370.00',
  due_date: invoiceExample.due_date,
  total_amount_kes: invoiceExample.total_amount_kes,
  invoice_number: invoiceExample.invoice_number,
}

const pageHtml = `<!doctype html><html lang="en"><title>Bill</title><body><h1>Syokimau Estate</h1><p>Account H12 · Balance KSh 3,370 · Due 15 Jan 2027</p></body></html>`
const expiredHtml = `<!doctype html><html lang="en"><title>Link expired</title><body><h1>This bill link has expired</h1><p>Ask the estate office for a new link.</p></body></html>`

export const getSignedLinkPageRoute = createRoute({
  method: 'get',
  path: '/s/{token}',
  operationId: 'getSignedLinkPage',
  summary:
    'Server-rendered HTML: PDF and balance, no login, valid 30 days (spec §9.1). Expired state included.',
  tags,
  'x-swums-owner': 'B2.08',
  security: security.none,
  request: { params: TokenParams },
  responses: responses(
    {
      200: html('Bill page.', pageHtml),
      410: html('LINK_EXPIRED.', expiredHtml),
    },
    { 501: error('NOT_IMPLEMENTED.') },
  ),
})

export const getSignedLinkBalanceRoute = createRoute({
  method: 'get',
  path: '/s/{token}/balance',
  operationId: 'getSignedLinkBalance',
  summary: 'JSON balance for the signed link (used by the HTML page and tests).',
  tags,
  'x-swums-owner': 'B2.08',
  security: security.none,
  request: { params: TokenParams },
  responses: responses(
    {
      200: json(SignedLinkBalanceSchema, 'Balance.', balanceExample),
      410: error('LINK_EXPIRED.'),
    },
    { 501: error('NOT_IMPLEMENTED.') },
  ),
})

export const getSignedLinkPdfRoute = createRoute({
  method: 'get',
  path: '/s/{token}/pdf',
  operationId: 'getSignedLinkPdf',
  summary: 'Invoice PDF for the signed link.',
  tags,
  'x-swums-owner': 'B2.08',
  security: security.none,
  request: { params: TokenParams },
  responses: responses(
    {
      200: pdf('Invoice PDF.'),
      410: error('LINK_EXPIRED.'),
      404: error('NOT_FOUND: PDF not ready.'),
    },
    { 501: error('NOT_IMPLEMENTED.') },
  ),
})

export const signedLinkRoutes = [getSignedLinkPageRoute, getSignedLinkBalanceRoute, getSignedLinkPdfRoute] as const
