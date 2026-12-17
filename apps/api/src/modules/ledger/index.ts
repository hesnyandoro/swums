/**
 * Ledger and allocation boundary (B1.11 / INV-07).
 * Append-only posts, balance = SUM(ledger), deterministic FIFO allocation.
 * Callers own the transaction; lock the account before post + allocate.
 */
export const ledgerModuleId = 'ledger' as const

export {
  LedgerInputError,
  formatLedgerMoney,
  parseLedgerMoney,
  wholeShillingsToLedgerMoney,
} from './money'
export { postLedgerEntry } from './post'
export { accountBalance } from './balance'
export { lockAccount, lockAccounts } from './lock'
export { allocateAccount } from './allocate'
export { reverseAllocationsForCredits, reverseAllocationsForDebit } from './reverse'
export { invoicePaymentStatus, hasUnallocatedCreditWhileUnpaid } from './status'
export type {
  AllocateAccountResult,
  CreatedAllocation,
  LedgerEntryType,
  PostLedgerEntryInput,
  PostLedgerEntryResult,
  SqlClient,
} from './types'
export type { ReversedAllocation } from './reverse'
export type { DerivedPaymentStatus } from './status'
