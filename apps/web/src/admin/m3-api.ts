import type {
  Account,
  Approval,
  BillingSettings,
  Customer,
  Customer360,
  DeadLetter,
  ImportPreview,
  LateFee,
  LateFeeJobRun,
  LedgerEntry,
  Meter,
  MeterSwap,
  Note,
  PaymentCorrection,
  Tariff,
} from '@swums/api-contract'
import { api } from '../api'
import { HttpError } from '../query'
import type { Page } from './api'

export interface DataRightsResult {
  request_id: string
  kind: 'ACCESS' | 'CORRECTION' | 'DELETION'
  export?: Record<string, unknown>
}

export interface AccountImportResult {
  imported: number
  import_id: string
  content_sha256?: string
  net_opening_balance_kes?: string
}

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let code = `HTTP_${response.status}`
    try {
      const body = (await response.json()) as { error?: { code?: string } }
      if (body.error?.code) code = body.error.code
    } catch {
      // Non-JSON errors still surface as the status code.
    }
    throw new HttpError(response.status, code)
  }
  return response.json() as Promise<T>
}

function asPage<T>(value: unknown): Page<T> {
  if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)) {
    throw new HttpError(500, 'HTTP_500')
  }
  const cursor = 'next_cursor' in value ? value.next_cursor : null
  return { items: value.items as T[], next_cursor: typeof cursor === 'string' ? cursor : null }
}

export async function listCustomers(q?: string): Promise<Page<Customer>> {
  return asPage(await readJson(await api.admin.customers.$get({ query: q ? { q } : {} })))
}

export async function getCustomer(id: string): Promise<Customer360> {
  return readJson(await api.admin.customers[':id'].$get({ param: { id } }))
}

export async function createDataRights(
  id: string,
  input: { kind: DataRightsResult['kind']; reason: string; correction?: Record<string, string> },
): Promise<DataRightsResult> {
  return readJson(
    await api.admin.customers[':id']['data-rights'].$post({
      param: { id },
      json: input.correction ? input : { kind: input.kind, reason: input.reason },
    }),
  )
}

export async function listAccounts(): Promise<Page<Account>> {
  return asPage(await readJson(await api.admin.accounts.$get({ query: {} })))
}

export async function listAccountLedger(accountId: string): Promise<Page<LedgerEntry>> {
  return asPage(await readJson(await api.admin.accounts[':accountId'].ledger.$get({ param: { accountId }, query: {} })))
}

export async function listMeters(): Promise<Page<Meter>> {
  return asPage(await readJson(await api.admin.meters.$get({ query: {} })))
}

export async function createMeter(input: {
  serial_number: string
  installation_date: string
  property_id: string
  dial_digits: number
  initial_reading_m3: string
}): Promise<Meter> {
  return readJson(await api.admin.meters.$post({ json: input }))
}

export async function createMeterSwap(
  accountId: string,
  input: {
    old_meter_id: string
    new_meter_id: string
    old_final_reading_m3: string
    new_initial_reading_m3: string
    swap_date: string
  },
): Promise<MeterSwap> {
  return readJson(await api.admin.accounts[':accountId']['meter-swaps'].$post({ param: { accountId }, json: input }))
}

export async function listTariffs(): Promise<Page<Tariff>> {
  return asPage(await readJson(await api.admin.tariffs.$get({ query: {} })))
}

export async function publishTariff(id: string): Promise<Tariff> {
  return readJson(await api.admin.tariffs[':id'].publish.$post({ param: { id } }))
}

export async function getBillingSettings(): Promise<BillingSettings> {
  return readJson(await api.admin['billing-settings'].$get())
}

export async function updateBillingSettings(body: Omit<BillingSettings, 'id'>): Promise<BillingSettings> {
  return readJson(await api.admin['billing-settings'].$put({ json: body }))
}

export async function listApprovals(status?: Approval['status']): Promise<Page<Approval>> {
  return asPage(await readJson(await api.admin.approvals.$get({ query: status ? { status } : {} })))
}

export async function decideApproval(
  id: string,
  input: { decision: 'APPROVE' | 'REJECT'; reason: string },
): Promise<Approval> {
  return readJson(await api.admin.approvals[':id'].decide.$post({ param: { id }, json: input }))
}

export async function createCreditNote(
  accountId: string,
  input: { amount_kes: string; reason: string; original_invoice_id?: string },
): Promise<Note> {
  return readJson(
    await api.admin.accounts[':accountId']['credit-notes'].$post({
      param: { accountId },
      json: input.original_invoice_id
        ? input
        : { amount_kes: input.amount_kes, reason: input.reason },
    }),
  )
}

export async function createDebitNote(
  accountId: string,
  input: { amount_kes: string; reason: string; original_invoice_id?: string },
): Promise<Note> {
  return readJson(
    await api.admin.accounts[':accountId']['debit-notes'].$post({
      param: { accountId },
      json: input.original_invoice_id
        ? input
        : { amount_kes: input.amount_kes, reason: input.reason },
    }),
  )
}

export async function createPaymentCorrection(
  id: string,
  input: { kind: 'REVERSE' | 'REASSIGN'; reason: string; to_account_id?: string },
): Promise<PaymentCorrection> {
  return readJson(
    await api.admin.payments[':id'].corrections.$post({
      param: { id },
      json: input.to_account_id ? input : { kind: input.kind, reason: input.reason },
    }),
  )
}

export async function listLateFees(): Promise<Page<LateFee>> {
  return asPage(await readJson(await api.admin['late-fees'].$get({ query: {} })))
}

export async function waiveLateFee(id: string, reason: string): Promise<LateFee> {
  return readJson(await api.admin['late-fees'][':id'].waive.$post({ param: { id }, json: { reason } }))
}

/** Owner-only force run. The dashboard shows the button only when the API says it is available. */
export async function forceLateFeeRun(reason: string): Promise<LateFeeJobRun> {
  return readJson(await api.admin['late-fee-job'].run.$post({ json: { force: true, reason } }))
}

/**
 * R2-backed dead letters (B1.14). This call does not read Postgres, so the
 * screen still loads when the database is down.
 */
export async function listDeadLetters(): Promise<Page<DeadLetter>> {
  return asPage(await readJson(await api.admin['dead-letters'].$get({ query: { open_only: true } })))
}

export async function replayDeadLetter(key: string): Promise<DeadLetter> {
  return readJson(await api.admin['dead-letters'].replay.$post({ json: { key } }))
}

export async function dismissDeadLetter(key: string, reason: string): Promise<DeadLetter> {
  return readJson(await api.admin['dead-letters'].dismiss.$post({ json: { key, reason } }))
}

export async function getAccountImportTemplate(): Promise<string> {
  const response = await api.admin.imports.accounts.template.$get()
  if (!response.ok) {
    let code = `HTTP_${response.status}`
    try {
      const body = (await response.json()) as { error?: { code?: string } }
      if (body.error?.code) code = body.error.code
    } catch {
      // Template failures are still reported by status.
    }
    throw new HttpError(response.status, code)
  }
  return response.text()
}

export async function previewAccountImport(csv: string): Promise<ImportPreview> {
  return readJson(await api.admin.imports.accounts.preview.$post({ json: { csv } }))
}

export async function confirmAccountImport(input: {
  import_id: string
  csv: string
  content_sha256?: string
  idempotencyKey: string
}): Promise<AccountImportResult> {
  return readJson(
    await api.admin.imports.accounts.confirm.$post(
      {
        json: input.content_sha256
          ? { import_id: input.import_id, csv: input.csv, content_sha256: input.content_sha256 }
          : { import_id: input.import_id, csv: input.csv },
      },
      { headers: { 'idempotency-key': input.idempotencyKey } },
    ),
  )
}
