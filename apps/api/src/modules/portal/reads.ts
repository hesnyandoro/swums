/**
 * Portal read APIs (B3.01): dashboard, invoices, payments — scoped to the
 * linked customer_id (INV-17 object-level ownership).
 */

import { accountBalance } from '../ledger/balance'
import { invoicePaymentStatus } from '../ledger/status'
import type { SqlClient } from '../ledger/types'
import { PortalError } from './errors'
import {
  formatPortalTimestamp,
  toDateOnly,
  toLedgerMoneyDisplay,
  toWholeShillings,
} from './time'

export type PortalReceiptDto = {
  payment_id: string
  amount_kes: string
  method: string
  transaction_ref: string | null
  paid_at: string
  status: 'UNMATCHED' | 'CONFIRMED' | 'REVERSED'
}

export type PortalUsageRowDto = {
  billing_period: string
  usage_m3: string
  invoice_id: string | null
}

export type PortalDashboardDto = {
  account_id: string
  balance: string
  last_payment: PortalReceiptDto | null
  usage: PortalUsageRowDto[]
}

export type PortalInvoiceSummaryDto = {
  id: string
  invoice_number: string
  account_id: string
  account_number: string
  billing_period: string
  total_amount_kes: string
  due_date: string
  status: 'DRAFT' | 'POSTED' | 'CANCELLED'
  payment_status: 'UNPAID' | 'PARTIAL' | 'PAID'
  posted_at: string | null
  pdf_available: boolean
}

export type PortalInvoiceLineDto = {
  id: string
  line_type: string
  description: string
  period_label: string | null
  quantity: string | null
  unit_rate: string | null
  amount_kes: string
}

export type PortalInvoiceDto = PortalInvoiceSummaryDto & {
  period_start: string
  period_end: string
  usage_m3: string
  proof_cutoff_date: string
  tariff_label: string
  no_late_fee: boolean
  amount_allocated: string
  balance_brought_forward: string
  lines: PortalInvoiceLineDto[]
}

/** Assert the account belongs to customerId; return account_number or throw. */
export async function requireOwnedAccount(
  client: SqlClient,
  accountId: string,
  customerId: string,
): Promise<{ account_number: string }> {
  const result = await client.query<{ customer_id: string; account_number: string }>(
    `SELECT customer_id, account_number
       FROM accounts
      WHERE id = $1`,
    [accountId],
  )
  const row = result.rows[0]
  if (!row || row.customer_id !== customerId) {
    throw new PortalError('NOT_FOUND', 'Account not found')
  }
  return { account_number: row.account_number }
}

export async function getPortalDashboard(
  client: SqlClient,
  accountId: string,
  customerId: string,
): Promise<PortalDashboardDto> {
  await requireOwnedAccount(client, accountId, customerId)
  const balance = await accountBalance(client, accountId)

  const lastPay = await client.query<{
    id: string
    amount_kes: string
    method: string
    transaction_ref: string | null
    paid_at: Date | string
    status: 'UNMATCHED' | 'CONFIRMED' | 'REVERSED'
  }>(
    `SELECT id, amount_kes::text AS amount_kes, method, transaction_ref, paid_at, status
       FROM payments
      WHERE account_id = $1 AND status = 'CONFIRMED'
      ORDER BY paid_at DESC, id DESC
      LIMIT 1`,
    [accountId],
  )
  const pay = lastPay.rows[0]
  const last_payment: PortalReceiptDto | null = pay
    ? {
        payment_id: pay.id,
        amount_kes: toWholeShillings(pay.amount_kes),
        method: pay.method,
        transaction_ref: pay.transaction_ref,
        paid_at: formatPortalTimestamp(pay.paid_at),
        status: pay.status,
      }
    : null

  const usageRows = await client.query<{
    billing_period: string
    usage_m3: string | null
    invoice_id: string
  }>(
    `SELECT billing_period, usage_m3::text AS usage_m3, id AS invoice_id
       FROM invoices
      WHERE account_id = $1 AND status = 'POSTED'
      ORDER BY billing_period DESC, posted_at DESC
      LIMIT 12`,
    [accountId],
  )

  return {
    account_id: accountId,
    balance,
    last_payment,
    usage: usageRows.rows.map((row) => ({
      billing_period: row.billing_period,
      usage_m3: row.usage_m3 ?? '0.000',
      invoice_id: row.invoice_id,
    })),
  }
}

export async function listPortalInvoices(
  client: SqlClient,
  accountId: string,
  customerId: string,
  options: { limit?: number; cursor?: string } = {},
): Promise<{ items: PortalInvoiceSummaryDto[]; next_cursor: string | null }> {
  const { account_number } = await requireOwnedAccount(client, accountId, customerId)
  const limit = options.limit ?? 50
  const cursor = options.cursor ? decodeIdCursor(options.cursor) : null

  const result = await client.query<{
    id: string
    invoice_number: string
    account_id: string
    billing_period: string
    total_amount_kes: string
    due_date: Date | string
    status: 'DRAFT' | 'POSTED' | 'CANCELLED'
    posted_at: Date | string | null
    pdf_r2_key: string | null
  }>(
    `SELECT id, invoice_number, account_id, billing_period,
            total_amount_kes::text AS total_amount_kes, due_date, status,
            posted_at, pdf_r2_key
       FROM invoices
      WHERE account_id = $1
        AND status = 'POSTED'
        AND ($2::uuid IS NULL OR id < $2::uuid)
      ORDER BY posted_at DESC NULLS LAST, id DESC
      LIMIT $3`,
    [accountId, cursor, limit + 1],
  )

  const page = result.rows.slice(0, limit)
  const items: PortalInvoiceSummaryDto[] = []
  for (const row of page) {
    const payment = await invoicePaymentStatus(client, row.id)
    items.push({
      id: row.id,
      invoice_number: row.invoice_number,
      account_id: row.account_id,
      account_number,
      billing_period: row.billing_period,
      total_amount_kes: toWholeShillings(row.total_amount_kes),
      due_date: toDateOnly(row.due_date),
      status: row.status,
      payment_status: payment.status,
      posted_at: row.posted_at ? formatPortalTimestamp(row.posted_at) : null,
      pdf_available: row.pdf_r2_key !== null,
    })
  }
  const last = page[page.length - 1]
  return {
    items,
    next_cursor: result.rows.length > limit && last ? last.id : null,
  }
}

export async function getPortalInvoice(
  client: SqlClient,
  accountId: string,
  invoiceId: string,
  customerId: string,
): Promise<PortalInvoiceDto> {
  const { account_number } = await requireOwnedAccount(client, accountId, customerId)

  const result = await client.query<{
    id: string
    invoice_number: string
    account_id: string
    billing_period: string
    total_amount_kes: string
    due_date: Date | string
    status: 'DRAFT' | 'POSTED' | 'CANCELLED'
    posted_at: Date | string | null
    pdf_r2_key: string | null
    period_start: Date | string
    period_end: Date | string
    usage_m3: string | null
    proof_cutoff_date: Date | string
    no_late_fee: boolean
    tariff_name: string
    tariff_source: string
  }>(
    `SELECT i.id, i.invoice_number, i.account_id, i.billing_period,
            i.total_amount_kes::text AS total_amount_kes, i.due_date, i.status, i.posted_at,
            i.pdf_r2_key, i.period_start, i.period_end, i.usage_m3::text AS usage_m3,
            i.proof_cutoff_date, i.no_late_fee, t.name AS tariff_name, t.source AS tariff_source
       FROM invoices i
       JOIN tariffs t ON t.id = i.tariff_id
      WHERE i.id = $1 AND i.account_id = $2 AND i.status = 'POSTED'`,
    [invoiceId, accountId],
  )
  const row = result.rows[0]
  if (!row) {
    throw new PortalError('NOT_FOUND', 'Invoice not found')
  }

  const lines = await client.query<{
    id: string
    line_type: string
    description: string | null
    quantity: string | null
    unit_rate: string | null
    amount_kes: string
  }>(
    `SELECT id, line_type, description, quantity::text AS quantity,
            unit_rate::text AS unit_rate, amount_kes::text AS amount_kes
       FROM invoice_lines
      WHERE invoice_id = $1
      ORDER BY created_at, id`,
    [invoiceId],
  )

  const payment = await invoicePaymentStatus(client, invoiceId)
  const balance = await accountBalance(client, accountId)

  return {
    id: row.id,
    invoice_number: row.invoice_number,
    account_id: row.account_id,
    account_number,
    billing_period: row.billing_period,
    total_amount_kes: toWholeShillings(row.total_amount_kes),
    due_date: toDateOnly(row.due_date),
    status: row.status,
    payment_status: payment.status,
    posted_at: row.posted_at ? formatPortalTimestamp(row.posted_at) : null,
    pdf_available: row.pdf_r2_key !== null,
    period_start: toDateOnly(row.period_start),
    period_end: toDateOnly(row.period_end),
    usage_m3: row.usage_m3 ?? '0.000',
    proof_cutoff_date: toDateOnly(row.proof_cutoff_date),
    tariff_label: `Tariff: ${row.tariff_source} (${row.tariff_name})`,
    no_late_fee: row.no_late_fee,
    amount_allocated: payment.netAllocatedKes,
    balance_brought_forward: toLedgerMoneyDisplay(balance),
    lines: lines.rows.map((line) => ({
      id: line.id,
      line_type: line.line_type,
      description: line.description ?? line.line_type,
      period_label:
        line.line_type === 'WATER' && line.description
          ? line.description.replace(/^Water\s+/i, '') || null
          : null,
      quantity: line.quantity,
      unit_rate: line.unit_rate ? toLedgerMoneyDisplay(line.unit_rate) : null,
      amount_kes: toLedgerMoneyDisplay(line.amount_kes),
    })),
  }
}

export async function getPortalInvoicePdfMeta(
  client: SqlClient,
  accountId: string,
  invoiceId: string,
  customerId: string,
): Promise<{ pdf_r2_key: string; pdf_sha256: string }> {
  await requireOwnedAccount(client, accountId, customerId)
  const result = await client.query<{ pdf_r2_key: string | null; pdf_sha256: string | null }>(
    `SELECT pdf_r2_key, pdf_sha256
       FROM invoices
      WHERE id = $1 AND account_id = $2 AND status = 'POSTED'`,
    [invoiceId, accountId],
  )
  const row = result.rows[0]
  if (!row?.pdf_r2_key || !row.pdf_sha256) {
    throw new PortalError('NOT_FOUND', 'Invoice PDF not found')
  }
  return { pdf_r2_key: row.pdf_r2_key, pdf_sha256: row.pdf_sha256 }
}

export async function listPortalPayments(
  client: SqlClient,
  accountId: string,
  customerId: string,
  options: { limit?: number; cursor?: string } = {},
): Promise<{ items: PortalReceiptDto[]; next_cursor: string | null }> {
  await requireOwnedAccount(client, accountId, customerId)
  const limit = options.limit ?? 50
  const cursor = options.cursor ? decodeIdCursor(options.cursor) : null

  const result = await client.query<{
    id: string
    amount_kes: string
    method: string
    transaction_ref: string | null
    paid_at: Date | string
    status: 'UNMATCHED' | 'CONFIRMED' | 'REVERSED'
  }>(
    `SELECT id, amount_kes::text AS amount_kes, method, transaction_ref, paid_at, status
       FROM payments
      WHERE account_id = $1
        AND status IN ('CONFIRMED', 'REVERSED')
        AND ($2::uuid IS NULL OR id < $2::uuid)
      ORDER BY paid_at DESC, id DESC
      LIMIT $3`,
    [accountId, cursor, limit + 1],
  )

  const page = result.rows.slice(0, limit)
  const items = page.map((row) => ({
    payment_id: row.id,
    amount_kes: toWholeShillings(row.amount_kes),
    method: row.method,
    transaction_ref: row.transaction_ref,
    paid_at: formatPortalTimestamp(row.paid_at),
    status: row.status,
  }))
  const last = page[page.length - 1]
  return {
    items,
    next_cursor: result.rows.length > limit && last ? last.id : null,
  }
}

function decodeIdCursor(cursor: string): string {
  if (!/^[0-9a-f-]{36}$/i.test(cursor)) {
    throw new PortalError('VALIDATION_FAILED', 'Invalid pagination cursor')
  }
  return cursor
}
