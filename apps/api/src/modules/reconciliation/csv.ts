/**
 * M-Pesa Paybill organisation-portal CSV parser (B2.04).
 * Accepts common header aliases and Kenyan date/amount formats.
 */

export type ParsedStatementRow = {
  transactionRef: string
  amountKes: string
  paidAt: Date
  billRef: string | null
}

export class StatementCsvError extends Error {
  readonly code = 'VALIDATION_FAILED'

  constructor(message: string) {
    super(message)
    this.name = 'StatementCsvError'
  }
}

const TRANS_ID_HEADERS = new Set([
  'transid',
  'trans id',
  'transactionid',
  'transaction id',
  'receipt no',
  'receiptno',
  'receipt number',
  'transaction receipt',
  'mpesareceiptnumber',
])

const AMOUNT_HEADERS = new Set([
  'amount',
  'paid in',
  'paidin',
  'transaction amount',
  'trans amount',
])

const TIME_HEADERS = new Set([
  'transtime',
  'trans time',
  'completion time',
  'transaction date',
  'trans completed time',
  'completed time',
  'initiated time',
])

const BILL_REF_HEADERS = new Set([
  'billrefnumber',
  'bill ref number',
  'bill reference',
  'billreference',
  'account',
  'acc no',
  'accno',
  'account number',
])

/** Split a CSV line respecting double-quoted fields. */
export function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
      continue
    }
    if (ch === ',') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells
}

function normaliseHeader(value: string): string {
  return value
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
}

/** Parse whole-shilling KES amounts: "3370", "3,370", "3370.00". */
export function parseKesAmount(raw: string): string {
  const cleaned = raw.replace(/KES|KSh|Ksh|ksh|\s/g, '').replace(/,/g, '').trim()
  if (!cleaned) {
    throw new StatementCsvError(`Empty amount: '${raw}'`)
  }
  const match = /^(0|[1-9]\d*)(?:\.0{1,2})?$/.exec(cleaned)
  if (!match || match[1] === undefined) {
    throw new StatementCsvError(`Amount must be whole shillings, got '${raw}'`)
  }
  if (match[1] === '0') {
    throw new StatementCsvError(`Amount must be positive, got '${raw}'`)
  }
  return match[1]
}

/**
 * Parse M-Pesa / Kenyan timestamps into a Date.
 * Supports YYYYMMDDHHmmss, YYYY-MM-DD HH:mm:ss, DD/MM/YYYY HH:mm[:ss], ISO.
 */
export function parseKenyanTimestamp(raw: string): Date {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new StatementCsvError('Empty TransTime')
  }

  const compact = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(trimmed)
  if (compact) {
    const [, y, m, d, hh, mm, ss] = compact
    // Africa/Nairobi is UTC+3 year-round.
    const date = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}+03:00`)
    if (Number.isNaN(date.getTime())) {
      throw new StatementCsvError(`Invalid TransTime: '${raw}'`)
    }
    return date
  }

  const dash = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed)
  if (dash) {
    const [, y, m, d, hh, mm, ss] = dash
    const date = new Date(
      `${y}-${m}-${d}T${String(hh).padStart(2, '0')}:${mm}:${ss ?? '00'}+03:00`,
    )
    if (Number.isNaN(date.getTime())) {
      throw new StatementCsvError(`Invalid TransTime: '${raw}'`)
    }
    return date
  }

  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed)
  if (slash) {
    const [, d, m, y, hh, mm, ss] = slash
    const date = new Date(
      `${y}-${m!.padStart(2, '0')}-${d!.padStart(2, '0')}T${String(hh).padStart(2, '0')}:${mm}:${ss ?? '00'}+03:00`,
    )
    if (Number.isNaN(date.getTime())) {
      throw new StatementCsvError(`Invalid TransTime: '${raw}'`)
    }
    return date
  }

  const iso = new Date(trimmed)
  if (Number.isNaN(iso.getTime())) {
    throw new StatementCsvError(`Invalid TransTime: '${raw}'`)
  }
  return iso
}

type ColumnMap = {
  transId: number
  amount: number
  time: number
  billRef: number | null
}

function mapHeaders(headers: string[]): ColumnMap {
  const normalised = headers.map(normaliseHeader)
  const find = (set: Set<string>): number => {
    const index = normalised.findIndex((h) => set.has(h))
    return index
  }
  const transId = find(TRANS_ID_HEADERS)
  const amount = find(AMOUNT_HEADERS)
  const time = find(TIME_HEADERS)
  const billRef = find(BILL_REF_HEADERS)
  if (transId < 0 || amount < 0 || time < 0) {
    throw new StatementCsvError(
      'CSV must include TransID, Amount and TransTime columns (or M-Pesa portal equivalents)',
    )
  }
  return { transId, amount, time, billRef: billRef < 0 ? null : billRef }
}

/**
 * Parse a Paybill statement CSV into rows. Duplicate TransIDs within the file
 * keep the first occurrence (idempotent within the import).
 */
export function parsePaybillStatementCsv(csv: string): ParsedStatementRow[] {
  const text = csv.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  if (!text) {
    throw new StatementCsvError('CSV is empty')
  }
  const lines = text.split('\n').filter((line) => line.trim().length > 0)
  if (lines.length < 2) {
    throw new StatementCsvError('CSV must include a header row and at least one transaction')
  }

  const headers = splitCsvLine(lines[0]!)
  const columns = mapHeaders(headers)
  const seen = new Set<string>()
  const rows: ParsedStatementRow[] = []

  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i]!)
    const transactionRef = (cells[columns.transId] ?? '').trim().toUpperCase()
    if (!transactionRef) {
      throw new StatementCsvError(`Row ${i + 1}: TransID is required`)
    }
    if (seen.has(transactionRef)) {
      continue
    }
    seen.add(transactionRef)

    const amountKes = parseKesAmount(cells[columns.amount] ?? '')
    const paidAt = parseKenyanTimestamp(cells[columns.time] ?? '')
    const billRaw =
      columns.billRef === null ? '' : (cells[columns.billRef] ?? '').trim().toUpperCase()
    rows.push({
      transactionRef,
      amountKes,
      paidAt,
      billRef: billRaw.length > 0 ? billRaw : null,
    })
  }

  if (rows.length === 0) {
    throw new StatementCsvError('CSV has no transaction rows')
  }
  return rows
}
