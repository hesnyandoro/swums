import type { ImportPreview } from '@swums/api-contract'
import type { SqlClient } from '../ledger'

export type { SqlClient }

export type CustomerCategory = 'DOMESTIC' | 'MULTI_DWELLING' | 'COMMERCIAL' | 'INSTITUTION'

export class AccountImportError extends Error {
  readonly code: 'VALIDATION_FAILED' | 'CONFLICT' | 'NOT_FOUND' | 'DATABASE_UNAVAILABLE' | 'FORBIDDEN'

  constructor(
    code: AccountImportError['code'],
    message: string,
    readonly details?: { path: string; message: string }[],
  ) {
    super(message)
    this.name = 'AccountImportError'
    this.code = code
  }
}

/** One raw row before / during validation (CSV or JSON). */
export type AccountImportRawRow = {
  rowNo: number
  accountNumber: string
  customerName: string
  phone: string
  email: string | null
  address: string
  tariffCategory: string | null
  openingBalanceDate: string
  openingReadingM3: string
  openingBalanceKes: string
  meterSerial: string
  dialDigits: string
  meterMake: string | null
  meterModel: string | null
  installationDate: string | null
}

export type NormalizedAccountImportRow = {
  rowNo: number
  accountNumber: string
  customerName: string
  phone: string
  email: string | null
  address: string
  tariffCategory: CustomerCategory
  openingBalanceDate: string
  openingReadingM3: string
  /** NUMERIC(14,2) string; 0.00 means no ledger entry. */
  openingBalanceKes: string
  meterSerial: string
  dialDigits: number
  meterMake: string | null
  meterModel: string | null
  installationDate: string | null
  errors: string[]
  warnings: string[]
}

export type AccountImportTotals = {
  debit_opening_balance_kes: string
  credit_opening_balance_kes: string
  net_opening_balance_kes: string
}

export type AccountImportPreview = ImportPreview & {
  content_sha256: string
  totals: AccountImportTotals
}

export type AccountImportCommitResult = {
  imported: number
  import_id: string
  content_sha256: string
  net_opening_balance_kes: string
}

export type PreviewAccountImportInput = {
  csv?: string
  rows?: AccountImportRawRow[]
  actorEmail: string
  now: Date
  /** When true (default), never write. */
  dryRun?: boolean
}

export type ConfirmAccountImportInput = {
  importId: string
  csv?: string
  rows?: AccountImportRawRow[]
  contentSha256?: string
  idempotencyKey?: string | null
  actorEmail: string
  now: Date
  requestId?: string | null
}
