/** Minimal query surface so the module does not depend on a concrete driver. */
export type SqlClient = {
  query: <T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ) => Promise<{ rows: T[]; rowCount: number | null }>
}

export const LEDGER_ENTRY_TYPES = [
  'OPENING_BALANCE',
  'INVOICE',
  'LATE_FEE',
  'PAYMENT',
  'PAYMENT_REVERSAL',
  'CREDIT_NOTE',
  'DEBIT_NOTE',
] as const

export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number]

/** Debits that allocate in group 1 (oldest first), then LATE_FEE in group 2. */
export const PRIMARY_DEBIT_TYPES = new Set<LedgerEntryType>(['OPENING_BALANCE', 'INVOICE', 'DEBIT_NOTE'])

export const LATE_FEE_DEBIT_TYPE: LedgerEntryType = 'LATE_FEE'

/** Credits that can fund allocations (negative ledger amounts). */
export const CREDIT_ENTRY_TYPES = new Set<LedgerEntryType>(['PAYMENT', 'CREDIT_NOTE', 'OPENING_BALANCE'])

export type LedgerEntryRow = {
  id: string
  account_id: string
  entry_type: LedgerEntryType
  amount_kes: string
  reference_type: string
  reference_id: string
  posted_at: Date | string
}

export type AllocationRow = {
  id: string
  credit_entry_id: string
  debit_entry_id: string
  amount_kes: string
  credited_at: Date | string
  reverses_allocation_id: string | null
}

export type PostLedgerEntryInput = {
  accountId: string
  entryType: LedgerEntryType
  /** Signed NUMERIC(14,2) string. Positive = customer owes more. */
  amountKes: string
  referenceType: string
  referenceId: string
  postedAt: string | Date
  createdBy?: string | null
}

export type PostLedgerEntryResult = {
  id: string
  /** false when UNIQUE(entry_type, reference_type, reference_id) already held. */
  inserted: boolean
  amountKes: string
  entryType: LedgerEntryType
}

export type CreatedAllocation = {
  id: string
  creditEntryId: string
  debitEntryId: string
  amountKes: string
  creditedAt: string
}

export type AllocateAccountResult = {
  created: CreatedAllocation[]
}
