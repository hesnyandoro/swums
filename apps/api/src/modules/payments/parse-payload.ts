/**
 * Parse raw Daraja C2B / STK bodies for the mpesa-inbox consumer (B1.13).
 * TransTime / TransactionDate are Africa/Nairobi wall times with +03:00 (spec §5.1).
 */

export type PaymentMethod = 'PAYBILL' | 'TILL' | 'STK_PUSH'

export type ParsedInboxPayload =
  | {
      kind: 'daraja_c2b'
      transactionRef: string
      amountKes: string
      paidAt: Date
      method: PaymentMethod
      billRef: string | null
      phone: string | null
      hasReceipt: true
    }
  | {
      kind: 'daraja_stk'
      checkoutRequestId: string
      merchantRequestId: string | null
      resultCode: number
      resultDesc: string
      /** Present only when ResultCode is 0 and CallbackMetadata carries a receipt. */
      payment: {
        transactionRef: string
        amountKes: string
        paidAt: Date
        phone: string | null
      } | null
      hasReceipt: boolean
    }

export class PayloadParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PayloadParseError'
  }
}

/** YYYYMMDDHHmmss → Date with explicit +03:00 (never the Worker default zone). */
export function parseMpesaTransTime(value: string | number, field = 'TransTime'): Date {
  const text = String(value)
  if (!/^\d{14}$/.test(text)) {
    throw new PayloadParseError(`${field} must be YYYYMMDDHHmmss, got '${text}'`)
  }
  const iso = `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}T${text.slice(8, 10)}:${text.slice(10, 12)}:${text.slice(12, 14)}+03:00`
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    throw new PayloadParseError(`${field} is not a valid timestamp: '${text}'`)
  }
  return date
}

/**
 * Normalise a C2B / STK amount to a whole-shilling decimal string.
 * M-Pesa C2B amounts are whole shillings (spec §5.3).
 */
export function parseMpesaAmount(value: string | number, field = 'TransAmount'): string {
  const text = typeof value === 'number' ? String(value) : value.trim()
  const match = /^(0|[1-9]\d*)(?:\.0+)?$/.exec(text)
  if (!match || match[1] === undefined) {
    throw new PayloadParseError(`${field} must be whole shillings, got '${text}'`)
  }
  if (match[1] === '0') {
    throw new PayloadParseError(`${field} must be positive, got '${text}'`)
  }
  return match[1]
}

/** Trim + upper-case for Paybill account reference matching (spec §5.3). */
export function normalizeAccountRef(value: string): string {
  return value.trim().toUpperCase()
}

/** Compare phones as 2547… / 2541… digits (intent stores +254…; callbacks often omit +). */
export function normalizeMpesaPhone(value: string): string {
  const digits = value.replace(/\D/g, '')
  if (digits.startsWith('254') && digits.length === 12) return digits
  if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`
  if (digits.length === 9 && (digits.startsWith('7') || digits.startsWith('1'))) {
    return `254${digits}`
  }
  return digits
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PayloadParseError(`${label} must be a JSON object`)
  }
  return value as Record<string, unknown>
}

function optionalString(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new PayloadParseError(`${field} is required`)
  }
  return value
}

/** Pay Bill → PAYBILL; Buy Goods / Till → TILL (never match Till by phone). */
export function resolveC2bMethod(transactionType: string | null | undefined): PaymentMethod {
  const text = (transactionType ?? '').toLowerCase()
  if (text.includes('buy goods') || text.includes('till')) return 'TILL'
  return 'PAYBILL'
}

export function parseC2bPayload(raw: unknown): Extract<ParsedInboxPayload, { kind: 'daraja_c2b' }> {
  const body = asRecord(raw, 'C2B confirmation')
  const transactionRef = requireString(body.TransID, 'TransID')
  const amountKes = parseMpesaAmount(
    typeof body.TransAmount === 'string' || typeof body.TransAmount === 'number'
      ? body.TransAmount
      : '',
    'TransAmount',
  )
  const paidAt = parseMpesaTransTime(
    typeof body.TransTime === 'string' || typeof body.TransTime === 'number' ? body.TransTime : '',
    'TransTime',
  )
  const billRefRaw = optionalString(body.BillRefNumber)
  const billRef = billRefRaw && billRefRaw.trim() !== '' ? normalizeAccountRef(billRefRaw) : null
  const phoneRaw = optionalString(body.MSISDN)
  return {
    kind: 'daraja_c2b',
    transactionRef,
    amountKes,
    paidAt,
    method: resolveC2bMethod(optionalString(body.TransactionType)),
    billRef,
    phone: phoneRaw ? normalizeMpesaPhone(phoneRaw) : null,
    hasReceipt: true,
  }
}

function stkMetadataMap(
  items: unknown,
): Map<string, string | number> {
  const map = new Map<string, string | number>()
  if (!Array.isArray(items)) return map
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    if (typeof row.Name !== 'string') continue
    if (typeof row.Value === 'string' || typeof row.Value === 'number') {
      map.set(row.Name, row.Value)
    }
  }
  return map
}

export function parseStkPayload(raw: unknown): Extract<ParsedInboxPayload, { kind: 'daraja_stk' }> {
  const root = asRecord(raw, 'STK callback')
  const body = asRecord(root.Body, 'Body')
  const stk = asRecord(body.stkCallback, 'stkCallback')
  const checkoutRequestId = requireString(stk.CheckoutRequestID, 'CheckoutRequestID')
  const merchantRequestId = optionalString(stk.MerchantRequestID)
  if (typeof stk.ResultCode !== 'number' || !Number.isInteger(stk.ResultCode)) {
    throw new PayloadParseError('ResultCode must be an integer')
  }
  const resultCode = stk.ResultCode
  const resultDesc = typeof stk.ResultDesc === 'string' ? stk.ResultDesc : ''

  if (resultCode !== 0) {
    return {
      kind: 'daraja_stk',
      checkoutRequestId,
      merchantRequestId,
      resultCode,
      resultDesc,
      payment: null,
      hasReceipt: false,
    }
  }

  const meta = stkMetadataMap(
    stk.CallbackMetadata && typeof stk.CallbackMetadata === 'object'
      ? (stk.CallbackMetadata as Record<string, unknown>).Item
      : undefined,
  )
  const receipt = meta.get('MpesaReceiptNumber')
  if (receipt === undefined || String(receipt).trim() === '') {
    return {
      kind: 'daraja_stk',
      checkoutRequestId,
      merchantRequestId,
      resultCode,
      resultDesc,
      payment: null,
      hasReceipt: false,
    }
  }

  const amount = meta.get('Amount')
  const txnDate = meta.get('TransactionDate')
  const phone = meta.get('PhoneNumber')
  if (amount === undefined || txnDate === undefined) {
    throw new PayloadParseError('STK CallbackMetadata missing Amount or TransactionDate')
  }

  return {
    kind: 'daraja_stk',
    checkoutRequestId,
    merchantRequestId,
    resultCode,
    resultDesc,
    payment: {
      transactionRef: String(receipt).trim(),
      amountKes: parseMpesaAmount(amount, 'Amount'),
      paidAt: parseMpesaTransTime(txnDate, 'TransactionDate'),
      phone: phone === undefined ? null : normalizeMpesaPhone(String(phone)),
    },
    hasReceipt: true,
  }
}

export function parseInboxRawBody(
  kind: 'daraja_c2b' | 'daraja_stk',
  rawBody: string,
): ParsedInboxPayload {
  let json: unknown
  try {
    json = JSON.parse(rawBody) as unknown
  } catch {
    throw new PayloadParseError('raw R2 body is not valid JSON')
  }
  return kind === 'daraja_c2b' ? parseC2bPayload(json) : parseStkPayload(json)
}
