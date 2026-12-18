import type {
  BillingRun,
  BillingRunStatus,
  Notification,
  Payment,
  Reading,
  Report,
  ReportId,
} from '@swums/api-contract'
import { api } from '../api'
import { downloadBlob } from '../ui/csv'
import { HttpError } from '../query'
import type { ReportRequestQuery } from './report-query'

export interface Page<T> {
  items: T[]
  next_cursor: string | null
}

export interface RunItem {
  account_id: string
  account_number: string
  status: 'OK' | 'SKIPPED_NEEDS_READING' | 'ERROR'
  message: string | null
  invoice_id: string | null
}

export interface InvoiceRow {
  id: string
  invoice_number: string
  account_id: string
  account_number: string
  total_amount_kes: string
}

export interface StaffMe {
  kind: 'staff'
  email: string
  role: string
}

export interface StaffDashboard {
  last_heartbeat_at: string | null
}

export interface StatementImport {
  id: string
  imported_at: string
  imported_by: string
  covered_through: string
  row_count: number
  difference_count: number
}

export interface ReconciliationDifference {
  side: 'STATEMENT_ONLY' | 'PAYMENT_ONLY'
  transaction_ref: string
  amount_kes: string
  paid_at: string
  method: string
  payment_id: string | null
}

export interface Reconciliation {
  statement: StatementImport
  clean_through: string | null
  differences: ReconciliationDifference[]
}

export interface ManualNoticeInput {
  account_ids: string[]
  kind: 'BILL' | 'REMINDER_12' | 'REMINDER_15'
  period: string
  note?: string
}

async function throwIfNotOk(response: Response): Promise<void> {
  if (response.ok) return
  let code = `HTTP_${response.status}`
  try {
    const body = (await response.json()) as { error?: { code?: string } }
    if (body.error?.code) code = body.error.code
  } catch {
    // Non-JSON errors still surface as the status code.
  }
  throw new HttpError(response.status, code)
}

async function readJson<T>(response: Response): Promise<T> {
  await throwIfNotOk(response)
  return response.json() as Promise<T>
}

function asPage<T>(value: unknown): Page<T> {
  if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)) {
    throw new HttpError(500, 'HTTP_500')
  }
  const cursor = 'next_cursor' in value ? value.next_cursor : null
  return { items: value.items as T[], next_cursor: typeof cursor === 'string' ? cursor : null }
}

export async function getAdminMe(): Promise<StaffMe> {
  return readJson(await api.admin.me.$get())
}

export async function getAdminDashboard(): Promise<StaffDashboard> {
  return readJson(await api.admin.dashboard.$get())
}

export async function listBillingRuns(): Promise<Page<BillingRun>> {
  return asPage(await readJson(await api.admin['billing-runs'].$get({ query: {} })))
}

export async function createBillingRun(billingPeriod: string): Promise<BillingRun> {
  return readJson(await api.admin['billing-runs'].$post({ json: { billing_period: billingPeriod } }))
}

export async function listBillingRunItems(id: string): Promise<Page<RunItem>> {
  return asPage(await readJson(await api.admin['billing-runs'][':id'].items.$get({ param: { id }, query: {} })))
}

export async function listInvoices(billingPeriod: string): Promise<Page<InvoiceRow>> {
  return asPage(
    await readJson(await api.admin.invoices.$get({ query: { billing_period: billingPeriod } })),
  )
}

export async function calculateBillingRun(id: string): Promise<BillingRun> {
  return readJson(await api.admin['billing-runs'][':id'].calculate.$post({ param: { id } }))
}

export async function approveBillingRun(id: string): Promise<BillingRun> {
  return readJson(await api.admin['billing-runs'][':id'].approve.$post({ param: { id } }))
}

export async function postBillingRun(id: string, dumpOverrideReason: string | null): Promise<BillingRun> {
  return readJson(
    await api.admin['billing-runs'][':id'].post.$post({
      param: { id },
      json: dumpOverrideReason ? { dump_override_reason: dumpOverrideReason } : {},
    }),
  )
}

export async function dispatchBillingRun(id: string): Promise<BillingRun> {
  return readJson(await api.admin['billing-runs'][':id'].dispatch.$post({ param: { id } }))
}

export async function cancelBillingRun(id: string, reason: string): Promise<BillingRun> {
  return readJson(await api.admin['billing-runs'][':id'].cancel.$post({ param: { id }, json: { reason } }))
}

export async function listReadings(): Promise<Page<Reading>> {
  return asPage(await readJson(await api.admin.readings.$get({ query: {} })))
}

export async function reviewReading(
  id: string,
  action: 'APPROVE' | 'REJECT' | 'REQUEST_REREAD',
  reason: string,
): Promise<Reading> {
  return readJson(await api.admin.readings[':id'].review.$post({ param: { id }, json: { action, reason } }))
}

export async function listPayments(): Promise<Page<Payment>> {
  return asPage(await readJson(await api.admin.payments.$get({ query: {} })))
}

export async function importStatement(csv: string, coveredThrough: string): Promise<StatementImport> {
  return readJson(
    await api.admin.statements.import.$post({ json: { csv, covered_through: coveredThrough } }),
  )
}

export async function getReconciliation(id: string): Promise<Reconciliation> {
  return readJson(await api.admin.statements[':id'].reconciliation.$get({ param: { id } }))
}

export async function listNotifications(): Promise<Page<Notification>> {
  return asPage(await readJson(await api.admin.notifications.$get({ query: {} })))
}

export async function createManualNotices(input: ManualNoticeInput): Promise<{ notifications: Notification[] }> {
  return readJson(await api.admin.notifications.manual.$post({ json: input }))
}

export async function getReport(report: ReportId, query: ReportRequestQuery): Promise<Report> {
  return readJson(await api.admin.reports[':report'].$get({ param: { report }, query }))
}

/** Download `GET /admin/reports/{report}/csv` with the same filters as the JSON report. */
export async function downloadReportCsv(report: ReportId, query: ReportRequestQuery): Promise<string> {
  const response = await api.admin.reports[':report'].csv.$get({ param: { report }, query })
  await throwIfNotOk(response)
  const header = response.headers.get('content-disposition') ?? ''
  const filename = /filename="([^"]+)"/.exec(header)?.[1] ?? `${report}.csv`
  // Keep the server bytes. The API already emits RFC 4180 (CRLF, quoted fields).
  const blob = await response.blob()
  downloadBlob(filename, blob.type ? blob : new Blob([blob], { type: 'text/csv;charset=utf-8' }))
  return filename
}

const RUN_ORDER: readonly BillingRunStatus[] = [
  'DRAFT',
  'CALCULATING',
  'CALCULATED',
  'APPROVED',
  'POSTED',
  'DISPATCHED',
  'FAILED',
  'CANCELLED',
]

/** Keep a mutation result when a mock list still returns the earlier example. */
export function preferRun(fetched: BillingRun | null, override: BillingRun | null): BillingRun | null {
  if (!override) return fetched
  if (!fetched || fetched.id !== override.id) return override
  if (override.status === 'CANCELLED' || override.status === 'FAILED') return override
  return RUN_ORDER.indexOf(override.status) >= RUN_ORDER.indexOf(fetched.status) ? override : fetched
}
