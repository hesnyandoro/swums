import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger'

export type { Clock, SqlClient }

/** Methods that participate in Paybill statement reconciliation (INV-13). */
export const RECONCILABLE_METHODS = ['PAYBILL', 'STK_PUSH'] as const
export type ReconcilableMethod = (typeof RECONCILABLE_METHODS)[number]

/** Methods that must never appear as reconciliation differences (INV-13). */
export const EXCLUDED_METHODS = ['CASH', 'BANK', 'TILL'] as const

export type ReconciliationSide = 'STATEMENT_ONLY' | 'PAYMENT_ONLY' | 'AMOUNT_MISMATCH'

export type StatementImportDto = {
  id: string
  imported_at: string
  imported_by: string
  covered_through: string
  row_count: number
  difference_count: number
}

export type ReconciliationDifferenceDto = {
  side: ReconciliationSide
  transaction_ref: string
  amount_kes: string
  paid_at: string
  method: ReconcilableMethod
  payment_id: string | null
}

export type ReconciliationDto = {
  statement: StatementImportDto
  clean_through: string | null
  differences: ReconciliationDifferenceDto[]
}

export type StatementImportResult = {
  statement: StatementImportDto
  created: boolean
  matched: number
  differences: ReconciliationDifferenceDto[]
}

export class ReconciliationError extends Error {
  readonly code: 'NOT_FOUND' | 'VALIDATION_FAILED' | 'CONFLICT' | 'DATABASE_UNAVAILABLE'

  constructor(
    code: 'NOT_FOUND' | 'VALIDATION_FAILED' | 'CONFLICT' | 'DATABASE_UNAVAILABLE',
    message: string,
  ) {
    super(message)
    this.name = 'ReconciliationError'
    this.code = code
  }
}
