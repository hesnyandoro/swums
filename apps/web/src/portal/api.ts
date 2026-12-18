import type { Account, Customer, Invoice, InvoiceSummary, PaymentIntent } from '@swums/api-contract'
import { api, apiBaseUrl } from '../api'
import { HttpError } from '../query'

export class PortalApiError extends HttpError {
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(status, message)
    this.name = 'PortalApiError'
    this.code = code
  }
}

export interface PortalMe {
  customer: Customer
  accounts: Account[]
  linked_at?: string
}

export interface PortalReceipt {
  payment_id: string
  amount_kes: string
  method: string
  transaction_ref: string | null
  paid_at: string
  status: 'UNMATCHED' | 'CONFIRMED' | 'REVERSED'
}

export interface PortalDashboard {
  account_id: string
  balance: string
  last_payment: PortalReceipt | null
  usage: { billing_period: string; usage_m3: string; invoice_id: string | null }[]
}

export interface InvoicePage {
  items: InvoiceSummary[]
  next_cursor: string | null
}

export interface ReceiptPage {
  items: PortalReceipt[]
  next_cursor: string | null
}

function auth(token: string) {
  return { headers: { Authorization: `Bearer ${token}` } }
}

async function asError(response: Response): Promise<PortalApiError> {
  let code = 'INTERNAL'
  let message = response.statusText || 'Request failed'
  try {
    const body = (await response.json()) as { error?: { code?: string; message?: string } }
    if (body.error?.code) code = body.error.code
    if (body.error?.message) message = body.error.message
  } catch {
    // A non-JSON error still surfaces as a portal error.
  }
  return new PortalApiError(response.status, code, message)
}

export async function getPortalMe(token: string): Promise<PortalMe> {
  const response = await api.portal.me.$get({}, auth(token))
  if (!response.ok) throw await asError(response)
  return response.json() as Promise<PortalMe>
}

export async function linkPortalAccount(token: string, accountNumber: string): Promise<PortalMe> {
  const response = await api.portal.link.$post({ json: { account_number: accountNumber } }, auth(token))
  if (!response.ok) throw await asError(response)
  return response.json() as Promise<PortalMe>
}

/** D7: every account owned by the linked customer, for the switcher. */
export async function listPortalAccounts(token: string): Promise<Account[]> {
  const response = await api.portal.accounts.$get({}, auth(token))
  if (!response.ok) throw await asError(response)
  return response.json() as Promise<Account[]>
}

/** INV-16: sets unlinked_at. The Auth user stays. The old bearer then fails. */
export async function unlinkPortalAccount(token: string): Promise<{ unlinked: boolean }> {
  const response = await api.portal.unlink.$post({}, auth(token))
  if (!response.ok) throw await asError(response)
  return response.json() as Promise<{ unlinked: boolean }>
}

export async function getPortalDashboard(token: string, accountId: string): Promise<PortalDashboard> {
  const response = await api.portal.accounts[':accountId'].dashboard.$get({ param: { accountId } }, auth(token))
  if (!response.ok) throw await asError(response)
  return response.json() as Promise<PortalDashboard>
}

export async function listPortalInvoices(token: string, accountId: string): Promise<InvoicePage> {
  const response = await api.portal.accounts[':accountId'].invoices.$get(
    { param: { accountId }, query: {} },
    auth(token),
  )
  if (!response.ok) throw await asError(response)
  return response.json() as Promise<InvoicePage>
}

export async function getPortalInvoice(token: string, accountId: string, invoiceId: string): Promise<Invoice> {
  const response = await api.portal.accounts[':accountId'].invoices[':invoiceId'].$get(
    { param: { accountId, invoiceId } },
    auth(token),
  )
  if (!response.ok) throw await asError(response)
  return response.json() as Promise<Invoice>
}

export function invoicePdfPath(accountId: string, invoiceId: string): string {
  return `${apiBaseUrl}/portal/accounts/${accountId}/invoices/${invoiceId}/pdf`
}

export async function downloadInvoicePdf(token: string, accountId: string, invoiceId: string): Promise<void> {
  const response = await api.portal.accounts[':accountId'].invoices[':invoiceId'].pdf.$get(
    { param: { accountId, invoiceId } },
    auth(token),
  )
  if (!response.ok) throw await asError(response)
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `invoice-${invoiceId}.pdf`
  anchor.click()
  URL.revokeObjectURL(url)
}

export async function listPortalReceipts(token: string, accountId: string): Promise<ReceiptPage> {
  const response = await api.portal.accounts[':accountId'].payments.$get(
    { param: { accountId }, query: {} },
    auth(token),
  )
  if (!response.ok) throw await asError(response)
  return response.json() as Promise<ReceiptPage>
}

export async function createStkPush(
  token: string,
  accountId: string,
  body: { amount_kes: string; phone: string },
): Promise<PaymentIntent> {
  const response = await api.portal.accounts[':accountId']['stk-push'].$post(
    { param: { accountId }, json: body },
    auth(token),
  )
  if (!response.ok) throw await asError(response)
  return response.json() as Promise<PaymentIntent>
}

export async function getPaymentIntent(token: string, intentId: string): Promise<PaymentIntent> {
  const response = await api.portal['payment-intents'][':intentId'].$get({ param: { intentId } }, auth(token))
  if (!response.ok) throw await asError(response)
  return response.json() as Promise<PaymentIntent>
}
