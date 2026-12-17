/**
 * B2.08 public signed-link routes: HTML bill page, JSON balance, PDF download.
 */

import {
  errorEnvelope,
  getSignedLinkBalanceRoute,
  getSignedLinkPageRoute,
  getSignedLinkPdfRoute,
  implement,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { createClock } from '../clock'
import type { Env } from '../env'
import { MemoryKv, enforceSignedLinkViewRateLimits, type RateLimitKv } from '../lib/rate-limit'
import { resolveClientIp } from '../modules/auth/hooks'
import { DEFAULT_PAYBILL } from '../modules/billing/pdf'
import {
  renderSignedLinkBillPage,
  renderSignedLinkExpiredPage,
  renderSignedLinkInvalidPage,
} from '../modules/billing/signed-link-html'
import { verifyInvoiceLinkToken } from '../modules/billing/signed-link'
import type { SqlClient } from '../modules/ledger'
import { asSqlClient, connectAppRw } from '../modules/payments/db'

type SignedContext = Context<{ Bindings: Env }>

function envOf(c: Context): Env {
  return (c as SignedContext).env
}

function clockOf(env: Env) {
  return createClock({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
    AS_OF: env.AS_OF,
  })
}

function rateLimitKv(env: Env): RateLimitKv {
  return env.RATE_LIMIT_KV ?? new MemoryKv()
}

async function withSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new Error('Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

async function enforceSignedLinkLimits(c: Context, token: string): Promise<Response | null> {
  const env = envOf(c)
  const decision = await enforceSignedLinkViewRateLimits({
    kv: rateLimitKv(env),
    tokenId: token.slice(0, 64),
    ip: resolveClientIp(c.req.raw.headers),
    clock: clockOf(env),
  })
  if (!decision.allowed) {
    return c.html(renderSignedLinkInvalidPage(), 429, {
      'Retry-After': String(decision.retryAfterSeconds),
    })
  }
  return null
}

type InvoiceView = {
  id: string
  invoice_number: string
  account_number: string
  customer_name: string
  billing_period: string
  total_amount_kes: string
  due_date: string
  pdf_r2_key: string | null
  pdf_sha256: string | null
  balance: string
}

async function loadInvoiceView(client: SqlClient, invoiceId: string): Promise<InvoiceView | null> {
  const result = await client.query<{
    id: string
    invoice_number: string
    account_number: string
    customer_name: string
    billing_period: string
    total_amount_kes: string
    due_date: Date | string
    pdf_r2_key: string | null
    pdf_sha256: string | null
    account_id: string
  }>(
    `SELECT i.id, i.invoice_number, a.account_number, c.name AS customer_name, i.billing_period,
            i.total_amount_kes::text AS total_amount_kes, i.due_date,
            i.pdf_r2_key, i.pdf_sha256, i.account_id
       FROM invoices i
       JOIN accounts a ON a.id = i.account_id
       JOIN customers c ON c.id = a.customer_id
      WHERE i.id = $1 AND i.status = 'POSTED'`,
    [invoiceId],
  )
  const row = result.rows[0]
  if (!row) return null
  const balance = await client.query<{ balance: string }>(
    `SELECT coalesce(sum(amount_kes), 0)::text AS balance
       FROM ledger_entries WHERE account_id = $1`,
    [row.account_id],
  )
  const due =
    typeof row.due_date === 'string' ? row.due_date.slice(0, 10) : row.due_date.toISOString().slice(0, 10)
  return {
    id: row.id,
    invoice_number: row.invoice_number,
    account_number: row.account_number,
    customer_name: row.customer_name,
    billing_period: row.billing_period,
    total_amount_kes: row.total_amount_kes.split('.')[0] ?? row.total_amount_kes,
    due_date: due,
    pdf_r2_key: row.pdf_r2_key,
    pdf_sha256: row.pdf_sha256,
    balance: balance.rows[0]?.balance ?? '0.00',
  }
}

async function resolveToken(
  c: Context,
  token: string,
): Promise<
  | { kind: 'ok'; invoice: InvoiceView }
  | { kind: 'expired' }
  | { kind: 'invalid' }
  | { kind: 'unavailable' }
> {
  const env = envOf(c)
  const secret = env.INVOICE_LINK_SECRET?.trim() ?? ''
  if (!secret) return { kind: 'unavailable' }
  const verified = await verifyInvoiceLinkToken(secret, token, clockOf(env).now())
  if (!verified.ok) {
    if (verified.reason === 'expired') return { kind: 'expired' }
    return { kind: 'invalid' }
  }
  try {
    const invoice = await withSql(env, (client) => loadInvoiceView(client, verified.claims.invoiceId))
    if (!invoice) return { kind: 'invalid' }
    return { kind: 'ok', invoice }
  } catch {
    return { kind: 'unavailable' }
  }
}

const pageHandler = async (c: Context) => {
  const { token } = c.req.valid('param' as never) as { token: string }
  const limited = await enforceSignedLinkLimits(c, token)
  if (limited) return limited

  const resolved = await resolveToken(c, token)
  if (resolved.kind === 'expired') {
    return c.html(renderSignedLinkExpiredPage(), 410)
  }
  if (resolved.kind === 'invalid') {
    return c.html(renderSignedLinkInvalidPage(), 400)
  }
  if (resolved.kind === 'unavailable') {
    return c.html(renderSignedLinkInvalidPage(), 503)
  }

  const env = envOf(c)
  const paybill = env.MPESA_PAYBILL?.trim() || env.DARAJA_SHORTCODE?.trim() || DEFAULT_PAYBILL
  const html = renderSignedLinkBillPage({
    accountNumber: resolved.invoice.account_number,
    customerName: resolved.invoice.customer_name,
    invoiceNumber: resolved.invoice.invoice_number,
    billingPeriod: resolved.invoice.billing_period,
    totalAmountKes: resolved.invoice.total_amount_kes,
    dueDate: resolved.invoice.due_date,
    balance: resolved.invoice.balance,
    paybill,
    pdfHref: `/s/${token}/pdf`,
  })
  return c.html(html, 200)
}

const balanceHandler = async (c: Context) => {
  const { token } = c.req.valid('param' as never) as { token: string }
  const limited = await enforceSignedLinkLimits(c, token)
  if (limited) {
    return c.json(errorEnvelope('RATE_LIMITED', 'Too many requests'), 429)
  }

  const resolved = await resolveToken(c, token)
  if (resolved.kind === 'expired') {
    return c.json(errorEnvelope('LINK_EXPIRED', 'LINK_EXPIRED.'), 410)
  }
  if (resolved.kind === 'invalid') {
    return c.json(errorEnvelope('NOT_FOUND', 'Bill link not valid'), 404)
  }
  if (resolved.kind === 'unavailable') {
    return c.json(errorEnvelope('DATABASE_UNAVAILABLE', 'Service unavailable'), 503)
  }

  return c.json(
    {
      account_number: resolved.invoice.account_number,
      balance: resolved.invoice.balance.includes('.')
        ? resolved.invoice.balance
        : `${resolved.invoice.balance}.00`,
      due_date: resolved.invoice.due_date,
      total_amount_kes: resolved.invoice.total_amount_kes,
      invoice_number: resolved.invoice.invoice_number,
    },
    200,
  )
}

const pdfHandler = async (c: Context) => {
  const { token } = c.req.valid('param' as never) as { token: string }
  const limited = await enforceSignedLinkLimits(c, token)
  if (limited) {
    return c.json(errorEnvelope('RATE_LIMITED', 'Too many requests'), 429)
  }

  const resolved = await resolveToken(c, token)
  if (resolved.kind === 'expired') {
    return c.json(errorEnvelope('LINK_EXPIRED', 'LINK_EXPIRED.'), 410)
  }
  if (resolved.kind === 'invalid') {
    return c.json(errorEnvelope('NOT_FOUND', 'Bill link not valid'), 404)
  }
  if (resolved.kind === 'unavailable') {
    return c.json(errorEnvelope('DATABASE_UNAVAILABLE', 'Service unavailable'), 503)
  }

  const key = resolved.invoice.pdf_r2_key
  const sha = resolved.invoice.pdf_sha256
  if (!key || !sha) {
    return c.json(errorEnvelope('NOT_FOUND', 'NOT_FOUND: PDF not ready.'), 404)
  }

  const object = await envOf(c).OBJECTS.get(key)
  if (!object) {
    return c.json(errorEnvelope('NOT_FOUND', 'NOT_FOUND: PDF not ready.'), 404)
  }

  const bytes = new Uint8Array(await object.arrayBuffer())
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      etag: `"${sha}"`,
      'cache-control': 'private, max-age=300',
      'content-disposition': `inline; filename="${resolved.invoice.invoice_number}.pdf"`,
    },
  })
}

export const signedLinkImplementations: RouteImplementation[] = [
  implement(getSignedLinkPageRoute, pageHandler as never),
  implement(getSignedLinkBalanceRoute, balanceHandler as never),
  implement(getSignedLinkPdfRoute, pdfHandler as never),
]
