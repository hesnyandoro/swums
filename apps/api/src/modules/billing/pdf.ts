/**
 * Invoice PDF generation (B2.08 / §7.3).
 *
 * Pure-JS via pdf-lib (Workers-compatible; no headless browser). Renders a
 * bilingual MAVWASCO / Syokimau Estate bill, stores bytes in R2, and persists
 * pdf_r2_key + pdf_sha256 on the invoice.
 */

import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { SqlClient } from '../ledger/types'

export const DEFAULT_PAYBILL = 'XXXXXX'
export const TARIFF_LABEL = 'Tariff: GN 2703 (interim, pending approved tariff)'

export type InvoicePdfData = {
  invoiceId: string
  invoiceNumber: string
  billingPeriod: string
  accountNumber: string
  customerName: string
  meterNumber: string | null
  prevReading: string | null
  currReading: string | null
  usageM3: string | null
  totalAmountKes: string
  dueDate: string
  periodStart: string
  periodEnd: string
  lines: Array<{
    lineType: string
    description: string | null
    quantity: string | null
    unitRate: string | null
    amountKes: string
  }>
  pdfR2Key: string | null
  pdfSha256: string | null
}

export type GenerateInvoicePdfInput = {
  invoiceNumber: string
  billingPeriod: string
  accountNumber: string
  customerName: string
  meterNumber?: string | null
  prevReading?: string | null
  currReading?: string | null
  usageM3?: string | null
  totalAmountKes: string
  dueDate: string
  periodStart: string
  periodEnd: string
  lines: InvoicePdfData['lines']
  paybill: string
  balanceBroughtForward?: string | null
}

function formatKes(amount: string): string {
  const whole = amount.includes('.') ? amount.split('.')[0]! : amount
  const n = Number(whole)
  if (!Number.isFinite(n)) return `KSh ${whole}`
  return `KSh ${n.toLocaleString('en-KE')}`
}

function formatDial(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '-'
  const n = Number(value)
  if (!Number.isFinite(n)) return value
  return n.toFixed(3)
}

/** Hex SHA-256 of PDF bytes (crypto.subtle). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function invoicePdfR2Key(billingPeriod: string, invoiceNumber: string): string {
  return `invoices/${billingPeriod}/${invoiceNumber}.pdf`
}

/**
 * Build a clean A4 invoice PDF. ASCII-safe English + Swahili labels for
 * Helvetica (WinAnsi). Returns raw PDF bytes starting with %PDF-.
 */
export async function generateInvoicePdfBytes(input: GenerateInvoicePdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setTitle(`Invoice ${input.invoiceNumber}`)
  doc.setAuthor('SWUMS / Syokimau Estate')
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const page = doc.addPage([595.28, 841.89]) // A4
  const { height } = page.getSize()
  const margin = 48
  let y = height - margin
  const ink = rgb(0.08, 0.12, 0.16)
  const muted = rgb(0.35, 0.4, 0.45)
  const rule = rgb(0.75, 0.78, 0.8)

  const line = (text: string, size = 11, face = font, color = ink) => {
    page.drawText(text, { x: margin, y, size, font: face, color })
    y -= size + 6
  }

  const pair = (en: string, sw: string, value: string) => {
    page.drawText(`${en} / ${sw}`, { x: margin, y, size: 9, font, color: muted })
    page.drawText(value, { x: margin + 220, y, size: 11, font: bold, color: ink })
    y -= 16
  }

  line('MAVWASCO / Syokimau Estate', 16, bold)
  line('Water bill / Bili ya maji', 11, font, muted)
  y -= 8
  page.drawLine({
    start: { x: margin, y },
    end: { x: 595.28 - margin, y },
    thickness: 1,
    color: rule,
  })
  y -= 20

  pair('Invoice number', 'Nambari ya bili', input.invoiceNumber)
  pair('Billing period', 'Kipindi', input.billingPeriod)
  pair('Account', 'Akaunti', input.accountNumber)
  pair('Customer', 'Mteja', input.customerName)
  pair('Meter', 'Mita', input.meterNumber?.trim() || '-')
  pair('Period', 'Kipindi cha usomaji', `${input.periodStart} - ${input.periodEnd}`)
  pair('Previous reading', 'Usomaji wa awali', formatDial(input.prevReading))
  pair('Current reading', 'Usomaji wa sasa', formatDial(input.currReading))
  pair('Usage', 'Matumizi (m3)', formatDial(input.usageM3))
  pair('Due date', 'Tarehe ya malipo', input.dueDate)
  if (input.balanceBroughtForward) {
    pair('Balance brought forward', 'Salio lililoletwa', formatKes(input.balanceBroughtForward))
  }

  y -= 8
  line('Charges / Malipo', 12, bold)
  y -= 2
  for (const row of input.lines) {
    const qty =
      row.quantity !== null && row.quantity !== undefined
        ? ` x ${formatDial(row.quantity)}${row.unitRate ? ` @ ${row.unitRate}` : ''}`
        : ''
    const label = (row.description?.trim() || row.lineType) + qty
    page.drawText(label.slice(0, 60), { x: margin, y, size: 10, font, color: ink })
    const amount = formatKes(row.amountKes)
    const aw = bold.widthOfTextAtSize(amount, 10)
    page.drawText(amount, {
      x: 595.28 - margin - aw,
      y,
      size: 10,
      font: bold,
      color: ink,
    })
    y -= 14
  }

  y -= 6
  page.drawLine({
    start: { x: margin, y },
    end: { x: 595.28 - margin, y },
    thickness: 1,
    color: rule,
  })
  y -= 18
  pair('Total due', 'Jumla', formatKes(input.totalAmountKes))
  y -= 6
  line(TARIFF_LABEL, 9, font, muted)

  y -= 12
  line('How to pay / Jinsi ya kulipa', 12, bold)
  line(`M-Pesa Paybill: ${input.paybill}`, 11, bold)
  line(`Account number / Nambari ya akaunti: ${input.accountNumber}`, 11)
  line(`Amount / Kiasi: ${formatKes(input.totalAmountKes)}`, 11)
  line(`Due / Malipo kabla ya: ${input.dueDate}`, 11)
  y -= 8
  line('Thank you / Asante.', 10, font, muted)

  return doc.save()
}

export async function loadInvoicePdfData(
  client: SqlClient,
  invoiceId: string,
): Promise<InvoicePdfData | null> {
  const result = await client.query<{
    id: string
    invoice_number: string
    billing_period: string
    account_number: string
    customer_name: string
    meter_number: string | null
    prev_reading: string | null
    curr_reading: string | null
    usage_m3: string | null
    total_amount_kes: string
    due_date: Date | string
    period_start: Date | string
    period_end: Date | string
    pdf_r2_key: string | null
    pdf_sha256: string | null
    status: string
  }>(
    `SELECT i.id, i.invoice_number, i.billing_period, a.account_number, c.name AS customer_name,
            m.serial_number AS meter_number,
            prev.reading_value::text AS prev_reading,
            curr.reading_value::text AS curr_reading,
            i.usage_m3::text AS usage_m3,
            i.total_amount_kes::text AS total_amount_kes,
            i.due_date, i.period_start, i.period_end,
            i.pdf_r2_key, i.pdf_sha256, i.status
       FROM invoices i
       JOIN accounts a ON a.id = i.account_id
       JOIN customers c ON c.id = a.customer_id
       LEFT JOIN meter_readings prev ON prev.id = i.prev_reading_id
       LEFT JOIN meter_readings curr ON curr.id = i.curr_reading_id
       LEFT JOIN meters m ON m.id = curr.meter_id
      WHERE i.id = $1`,
    [invoiceId],
  )
  const row = result.rows[0]
  if (!row || row.status !== 'POSTED') return null

  const lines = await client.query<{
    line_type: string
    description: string | null
    quantity: string | null
    unit_rate: string | null
    amount_kes: string
  }>(
    `SELECT line_type, description, quantity::text AS quantity,
            unit_rate::text AS unit_rate, amount_kes::text AS amount_kes
       FROM invoice_lines
      WHERE invoice_id = $1
      ORDER BY created_at, id`,
    [invoiceId],
  )

  const toDate = (v: Date | string) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10))

  return {
    invoiceId: row.id,
    invoiceNumber: row.invoice_number,
    billingPeriod: row.billing_period,
    accountNumber: row.account_number,
    customerName: row.customer_name,
    meterNumber: row.meter_number,
    prevReading: row.prev_reading,
    currReading: row.curr_reading,
    usageM3: row.usage_m3,
    totalAmountKes: row.total_amount_kes.split('.')[0] ?? row.total_amount_kes,
    dueDate: toDate(row.due_date),
    periodStart: toDate(row.period_start),
    periodEnd: toDate(row.period_end),
    lines: lines.rows.map((l) => ({
      lineType: l.line_type,
      description: l.description,
      quantity: l.quantity,
      unitRate: l.unit_rate,
      amountKes: l.amount_kes,
    })),
    pdfR2Key: row.pdf_r2_key,
    pdfSha256: row.pdf_sha256,
  }
}

export type PersistInvoicePdfResult =
  | { status: 'created'; r2Key: string; sha256: string; bytes: Uint8Array }
  | { status: 'already_present'; r2Key: string; sha256: string; bytes: Uint8Array | null }

/**
 * Generate (or reuse) the invoice PDF, put it in R2, and set pdf_r2_key +
 * pdf_sha256 atomically when still null. Idempotent when both columns are set
 * and the R2 object exists.
 */
export async function persistInvoicePdf(
  client: SqlClient,
  objects: R2Bucket,
  invoiceId: string,
  options: { paybill?: string; balanceBroughtForward?: string | null } = {},
): Promise<PersistInvoicePdfResult | null> {
  const data = await loadInvoicePdfData(client, invoiceId)
  if (!data) return null

  const key = invoicePdfR2Key(data.billingPeriod, data.invoiceNumber)

  if (data.pdfR2Key && data.pdfSha256) {
    const existing = await objects.get(data.pdfR2Key)
    if (existing) {
      const bytes = new Uint8Array(await existing.arrayBuffer())
      return {
        status: 'already_present',
        r2Key: data.pdfR2Key,
        sha256: data.pdfSha256,
        bytes,
      }
    }
    // Keys set but object missing: regenerate into the same key path below.
  }

  const bytes = await generateInvoicePdfBytes({
    invoiceNumber: data.invoiceNumber,
    billingPeriod: data.billingPeriod,
    accountNumber: data.accountNumber,
    customerName: data.customerName,
    meterNumber: data.meterNumber,
    prevReading: data.prevReading,
    currReading: data.currReading,
    usageM3: data.usageM3,
    totalAmountKes: data.totalAmountKes,
    dueDate: data.dueDate,
    periodStart: data.periodStart,
    periodEnd: data.periodEnd,
    lines: data.lines,
    paybill: options.paybill?.trim() || DEFAULT_PAYBILL,
    balanceBroughtForward: options.balanceBroughtForward,
  })
  const sha256 = await sha256Hex(bytes)

  await objects.put(key, bytes, {
    httpMetadata: { contentType: 'application/pdf' },
    customMetadata: { sha256, invoiceId },
  })

  const updated = await client.query<{ pdf_r2_key: string; pdf_sha256: string }>(
    `UPDATE invoices
        SET pdf_r2_key = $2,
            pdf_sha256 = $3,
            updated_at = now()
      WHERE id = $1
        AND status = 'POSTED'
        AND pdf_r2_key IS NULL
        AND pdf_sha256 IS NULL
      RETURNING pdf_r2_key, pdf_sha256`,
    [invoiceId, key, sha256],
  )

  if (updated.rows[0]) {
    return { status: 'created', r2Key: key, sha256, bytes }
  }

  // Race: another worker filled the keys. Re-read.
  const again = await loadInvoicePdfData(client, invoiceId)
  if (again?.pdfR2Key && again.pdfSha256) {
    return {
      status: 'already_present',
      r2Key: again.pdfR2Key,
      sha256: again.pdfSha256,
      bytes,
    }
  }
  return { status: 'created', r2Key: key, sha256, bytes }
}
