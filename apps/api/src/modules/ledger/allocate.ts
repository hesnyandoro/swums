import { addMoney, formatLedgerMoney, minMoney, parseLedgerMoney } from './money'
import type {
  AllocateAccountResult,
  CreatedAllocation,
  LedgerEntryRow,
  LedgerEntryType,
  SqlClient,
} from './types'
import { CREDIT_ENTRY_TYPES, LATE_FEE_DEBIT_TYPE, PRIMARY_DEBIT_TYPES } from './types'

type WorkingEntry = {
  id: string
  entryType: LedgerEntryType
  amountCents: bigint
  postedAt: string
  referenceType: string
  referenceId: string
  /** credited_at for allocation rows: payment paid_at / note posted_at / OB posted_at. */
  creditedAt: string
}

type NoteHints = {
  /** CREDIT_NOTE → prefer this invoice's INVOICE ledger entry first. */
  preferDebitEntryId: string | null
  /** Waiver: allocate only to this LATE_FEE ledger entry. */
  onlyDebitEntryId: string | null
}

/**
 * Deterministic allocation routine (spec §4 / §7.2, INV-07).
 *
 * Call inside a short transaction after `lockAccount` / `lockAccounts`.
 * Re-runs are idempotent: only remaining available credit is paired with
 * remaining unpaid debit. Concurrent posts serialize on the account lock.
 *
 * Order: (1) OPENING_BALANCE / INVOICE / DEBIT_NOTE oldest first;
 * (2) LATE_FEE oldest first; surplus credit stays unallocated for the next run.
 * A credit note prefers its original invoice; a waiver targets only its late fee.
 */
export async function allocateAccount(client: SqlClient, accountId: string): Promise<AllocateAccountResult> {
  const entries = await loadEntries(client, accountId)
  if (entries.length === 0) {
    return { created: [] }
  }

  const netByCredit = new Map<string, bigint>()
  const netByDebit = new Map<string, bigint>()
  await loadAllocationNets(client, entries.map((e) => e.id), netByCredit, netByDebit)

  const zeroedCredits = await loadZeroedCreditEntryIds(client, accountId, entries)
  const noteHints = await loadCreditNoteHints(client, entries)

  const available = new Map<string, bigint>()
  const credits: WorkingEntry[] = []
  for (const entry of entries) {
    if (entry.amountCents >= 0n) continue
    if (!CREDIT_ENTRY_TYPES.has(entry.entryType)) continue
    if (zeroedCredits.has(entry.id)) {
      available.set(entry.id, 0n)
      continue
    }
    // available = −amount_kes − net_allocations (spec §4).
    const avail = addMoney(-entry.amountCents, -(netByCredit.get(entry.id) ?? 0n))
    available.set(entry.id, avail > 0n ? avail : 0n)
    if (avail > 0n) credits.push(entry)
  }

  const unpaid = new Map<string, bigint>()
  const primaryDebits: WorkingEntry[] = []
  const lateFeeDebits: WorkingEntry[] = []
  for (const entry of entries) {
    if (entry.amountCents <= 0n) continue
    const remaining = addMoney(entry.amountCents, -(netByDebit.get(entry.id) ?? 0n))
    unpaid.set(entry.id, remaining > 0n ? remaining : 0n)
    if (remaining <= 0n) continue
    if (PRIMARY_DEBIT_TYPES.has(entry.entryType)) primaryDebits.push(entry)
    else if (entry.entryType === LATE_FEE_DEBIT_TYPE) lateFeeDebits.push(entry)
  }

  sortOldestFirst(credits)
  sortOldestFirst(primaryDebits)
  sortOldestFirst(lateFeeDebits)

  const created: CreatedAllocation[] = []

  for (const credit of credits) {
    let left = available.get(credit.id) ?? 0n
    if (left <= 0n) continue

    const hints = noteHints.get(credit.id) ?? { preferDebitEntryId: null, onlyDebitEntryId: null }

    if (hints.onlyDebitEntryId) {
      left = await pair(client, credit, hints.onlyDebitEntryId, left, unpaid, created)
      available.set(credit.id, left)
      continue
    }

    if (hints.preferDebitEntryId) {
      left = await pair(client, credit, hints.preferDebitEntryId, left, unpaid, created)
    }

    for (const debit of primaryDebits) {
      if (left <= 0n) break
      left = await pair(client, credit, debit.id, left, unpaid, created)
    }
    for (const debit of lateFeeDebits) {
      if (left <= 0n) break
      left = await pair(client, credit, debit.id, left, unpaid, created)
    }
    available.set(credit.id, left)
  }

  return { created }
}

async function pair(
  client: SqlClient,
  credit: WorkingEntry,
  debitId: string,
  creditLeft: bigint,
  unpaid: Map<string, bigint>,
  created: CreatedAllocation[],
): Promise<bigint> {
  const debitLeft = unpaid.get(debitId) ?? 0n
  if (debitLeft <= 0n || creditLeft <= 0n) return creditLeft
  const take = minMoney(creditLeft, debitLeft)
  if (take <= 0n) return creditLeft

  const amountKes = formatLedgerMoney(take)
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO allocations (credit_entry_id, debit_entry_id, amount_kes, credited_at)
     VALUES ($1, $2, $3::numeric, $4::timestamptz)
     RETURNING id`,
    [credit.id, debitId, amountKes, credit.creditedAt],
  )
  const id = inserted.rows[0]?.id
  if (!id) throw new Error('allocation insert returned no id')

  unpaid.set(debitId, addMoney(debitLeft, -take))
  created.push({
    id,
    creditEntryId: credit.id,
    debitEntryId: debitId,
    amountKes,
    creditedAt: credit.creditedAt,
  })
  return addMoney(creditLeft, -take)
}

async function loadEntries(client: SqlClient, accountId: string): Promise<WorkingEntry[]> {
  const result = await client.query<LedgerEntryRow>(
    `SELECT id, account_id, entry_type, amount_kes::text AS amount_kes,
            reference_type, reference_id, posted_at
       FROM ledger_entries
      WHERE account_id = $1
      ORDER BY posted_at ASC, id ASC`,
    [accountId],
  )
  return result.rows.map((row) => {
    const postedAt = toIso(row.posted_at)
    return {
      id: row.id,
      entryType: row.entry_type,
      amountCents: parseLedgerMoney(normalizeRaw(row.amount_kes)),
      postedAt,
      referenceType: row.reference_type,
      referenceId: row.reference_id,
      creditedAt: postedAt,
    }
  })
}

async function loadAllocationNets(
  client: SqlClient,
  entryIds: string[],
  netByCredit: Map<string, bigint>,
  netByDebit: Map<string, bigint>,
): Promise<void> {
  if (entryIds.length === 0) return
  const result = await client.query<{ credit_entry_id: string; debit_entry_id: string; amount_kes: string }>(
    `SELECT credit_entry_id, debit_entry_id, amount_kes::text AS amount_kes
       FROM allocations
      WHERE credit_entry_id = ANY($1::uuid[])
         OR debit_entry_id = ANY($1::uuid[])`,
    [entryIds],
  )
  for (const row of result.rows) {
    const amount = parseLedgerMoney(normalizeRaw(row.amount_kes))
    netByCredit.set(row.credit_entry_id, addMoney(netByCredit.get(row.credit_entry_id) ?? 0n, amount))
    netByDebit.set(row.debit_entry_id, addMoney(netByDebit.get(row.debit_entry_id) ?? 0n, amount))
  }
}

/**
 * A credit entry's available credit is forced to 0 when a PaymentCorrection for
 * the same payment, with from_account_id equal to this entry's account, was
 * created on or after this entry's posted_at (spec §4).
 */
async function loadZeroedCreditEntryIds(
  client: SqlClient,
  accountId: string,
  entries: WorkingEntry[],
): Promise<Set<string>> {
  const paymentCredits = entries.filter(
    (e) => e.entryType === 'PAYMENT' && (e.referenceType === 'PAYMENT' || e.referenceType === 'PAYMENT_CORRECTION'),
  )
  if (paymentCredits.length === 0) return new Set()

  const corrections = await client.query<{
    id: string
    payment_id: string
    created_at: Date | string
  }>(
    `SELECT id, payment_id, created_at
       FROM payment_corrections
      WHERE from_account_id = $1`,
    [accountId],
  )
  if (corrections.rows.length === 0) return new Set()

  const correctionById = new Map(corrections.rows.map((row) => [row.id, row]))
  const correctionsByPayment = new Map<string, { createdAt: string }[]>()
  for (const row of corrections.rows) {
    const list = correctionsByPayment.get(row.payment_id) ?? []
    list.push({ createdAt: toIso(row.created_at) })
    correctionsByPayment.set(row.payment_id, list)
  }

  const zeroed = new Set<string>()
  for (const entry of paymentCredits) {
    let paymentId: string | null = null
    if (entry.referenceType === 'PAYMENT') {
      paymentId = entry.referenceId
    } else if (entry.referenceType === 'PAYMENT_CORRECTION') {
      paymentId = correctionById.get(entry.referenceId)?.payment_id ?? null
    }
    if (!paymentId) continue
    const related = correctionsByPayment.get(paymentId) ?? []
    for (const correction of related) {
      if (correction.createdAt >= entry.postedAt) {
        zeroed.add(entry.id)
        break
      }
    }
  }
  return zeroed
}

async function loadCreditNoteHints(
  client: SqlClient,
  entries: WorkingEntry[],
): Promise<Map<string, NoteHints>> {
  const creditNotes = entries.filter((e) => e.entryType === 'CREDIT_NOTE' && e.referenceType === 'NOTE')
  const hints = new Map<string, NoteHints>()
  if (creditNotes.length === 0) return hints

  const noteIds = creditNotes.map((e) => e.referenceId)
  const notes = await client.query<{
    id: string
    original_invoice_id: string | null
    late_fee_id: string | null
  }>(
    `SELECT id, original_invoice_id, late_fee_id FROM notes WHERE id = ANY($1::uuid[])`,
    [noteIds],
  )
  const noteById = new Map(notes.rows.map((row) => [row.id, row]))

  const invoiceIds = notes.rows.map((n) => n.original_invoice_id).filter((id): id is string => id !== null)
  const lateFeeIds = notes.rows.map((n) => n.late_fee_id).filter((id): id is string => id !== null)

  const invoiceLedger = new Map<string, string>()
  if (invoiceIds.length > 0) {
    const rows = await client.query<{ id: string; reference_id: string }>(
      `SELECT id, reference_id FROM ledger_entries
        WHERE entry_type = 'INVOICE' AND reference_type = 'INVOICE'
          AND reference_id = ANY($1::uuid[])`,
      [invoiceIds],
    )
    for (const row of rows.rows) invoiceLedger.set(row.reference_id, row.id)
  }

  const lateFeeLedger = new Map<string, string>()
  if (lateFeeIds.length > 0) {
    const rows = await client.query<{ id: string; reference_id: string }>(
      `SELECT id, reference_id FROM ledger_entries
        WHERE entry_type = 'LATE_FEE' AND reference_type = 'LATE_FEE'
          AND reference_id = ANY($1::uuid[])`,
      [lateFeeIds],
    )
    for (const row of rows.rows) lateFeeLedger.set(row.reference_id, row.id)
  }

  for (const entry of creditNotes) {
    const note = noteById.get(entry.referenceId)
    if (!note) {
      hints.set(entry.id, { preferDebitEntryId: null, onlyDebitEntryId: null })
      continue
    }
    hints.set(entry.id, {
      preferDebitEntryId: note.original_invoice_id ? (invoiceLedger.get(note.original_invoice_id) ?? null) : null,
      onlyDebitEntryId: note.late_fee_id ? (lateFeeLedger.get(note.late_fee_id) ?? null) : null,
    })
  }
  return hints
}

function sortOldestFirst(entries: WorkingEntry[]): void {
  entries.sort((a, b) => {
    if (a.postedAt < b.postedAt) return -1
    if (a.postedAt > b.postedAt) return 1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

function toIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`invalid timestamptz: ${value}`)
  }
  return parsed.toISOString()
}

function normalizeRaw(value: string): string {
  return value.includes('.') ? value : `${value}.00`
}
