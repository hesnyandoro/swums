/**
 * Corrections: credit & debit notes, payment REVERSE / REASSIGN, late-fee waiver
 * (B1.17 / INV-07 / INV-08, spec §4, §7.2).
 *
 * All paths are append-only on ledger and allocations. Callers own BEGIN/COMMIT.
 * Payment moves lock both accounts in id order via lockAccounts (INV-07).
 * Kept in its own file so B1.16 STK Push can land in parallel without conflicts.
 */

import {
  allocateAccount,
  formatLedgerMoney,
  hasUnallocatedCreditWhileUnpaid,
  lockAccount,
  lockAccounts,
  parseLedgerMoney,
  postLedgerEntry,
  reverseAllocationsForCredits,
  reverseAllocationsForDebit,
  type SqlClient,
} from '../ledger'
import {
  formatTimestamp,
  PaymentsOpsError,
  toWholeShillings,
} from './payments-ops'

export type CorrectionKind = 'REVERSE' | 'REASSIGN'
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED'
export type NoteKind = 'CREDIT_NOTE' | 'DEBIT_NOTE'

export type PaymentCorrectionDto = {
  id: string
  payment_id: string
  kind: CorrectionKind
  from_account_id: string
  to_account_id: string | null
  reason: string
  entered_by: string
  approved_by: string | null
  approval_status: ApprovalStatus
  created_at: string
}

export type NoteDto = {
  id: string
  kind: NoteKind
  account_id: string
  original_invoice_id: string | null
  late_fee_id: string | null
  reason: string
  amount_kes: string
  entered_by: string
  approved_by: string | null
  approval_status: ApprovalStatus
  posted_at: string | null
}

export type LateFeeDto = {
  id: string
  invoice_id: string
  account_id: string
  amount_kes: string
  applied_on: string
  status: 'OPEN' | 'WAIVED'
}

function requireReason(reason: string, label = 'Reason'): string {
  const trimmed = reason.trim()
  if (trimmed.length < 3) {
    throw new PaymentsOpsError('VALIDATION_FAILED', `${label} is required`)
  }
  return trimmed
}

function requirePositiveLedgerMoney(amountKes: string, field = 'amount_kes'): string {
  const cents = parseLedgerMoney(amountKes, field)
  if (cents <= 0n) {
    throw new PaymentsOpsError('VALIDATION_FAILED', `${field} must be a positive amount`)
  }
  return formatLedgerMoney(cents)
}

async function resolveStaff(
  client: SqlClient,
  email: string,
): Promise<{ id: string; email: string }> {
  const result = await client.query<{ id: string; email: string }>(
    `SELECT id, email FROM staff_users WHERE email = lower($1) AND active = true`,
    [email],
  )
  const row = result.rows[0]
  if (!row) {
    throw new PaymentsOpsError('VALIDATION_FAILED', `Active staff user not found for ${email}`)
  }
  return row
}

async function insertAudit(
  client: SqlClient,
  input: {
    staffId: string
    action: string
    entityType: string
    entityId: string
    reason?: string | null
    oldValues?: Record<string, unknown> | null
    newValues?: Record<string, unknown> | null
    requestId?: string | null
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (
       actor_kind, actor_staff_id, action, entity_type, entity_id, reason, old_values, new_values, request_id
     ) VALUES (
       'STAFF', $1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8
     )`,
    [
      input.staffId,
      input.action,
      input.entityType,
      input.entityId,
      input.reason ?? null,
      input.oldValues ? JSON.stringify(input.oldValues) : null,
      input.newValues ? JSON.stringify(input.newValues) : null,
      input.requestId ?? null,
    ],
  )
}

async function insertReceiptNotification(
  client: SqlClient,
  accountId: string,
  paymentId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO notifications (account_id, kind, channel, status, payment_id)
     VALUES ($1, 'RECEIPT', 'SMS', 'PENDING', $2)
     ON CONFLICT (payment_id) WHERE kind = 'RECEIPT' AND payment_id IS NOT NULL
     DO NOTHING`,
    [accountId, paymentId],
  )
}

async function assertAccountExists(client: SqlClient, accountId: string): Promise<void> {
  const result = await client.query<{ id: string }>(`SELECT id FROM accounts WHERE id = $1`, [
    accountId,
  ])
  if (!result.rows[0]) {
    throw new PaymentsOpsError('NOT_FOUND', 'Account not found')
  }
}

/**
 * Credit ledger entries for a payment on an account: the original PAYMENT row
 * and any PAYMENT entries posted by a REASSIGN onto this account.
 */
async function loadPaymentCreditEntryIds(
  client: SqlClient,
  accountId: string,
  paymentId: string,
): Promise<string[]> {
  const result = await client.query<{ id: string }>(
    `SELECT le.id
       FROM ledger_entries le
      WHERE le.account_id = $1
        AND le.entry_type = 'PAYMENT'
        AND (
          (le.reference_type = 'PAYMENT' AND le.reference_id = $2)
          OR (
            le.reference_type = 'PAYMENT_CORRECTION'
            AND EXISTS (
              SELECT 1 FROM payment_corrections pc
               WHERE pc.id = le.reference_id AND pc.payment_id = $2
            )
          )
        )
      ORDER BY le.posted_at ASC, le.id ASC`,
    [accountId, paymentId],
  )
  return result.rows.map((row) => row.id)
}

async function loadCorrectionDto(
  client: SqlClient,
  correctionId: string,
): Promise<PaymentCorrectionDto> {
  const result = await client.query<{
    id: string
    payment_id: string
    kind: CorrectionKind
    from_account_id: string
    to_account_id: string | null
    reason: string
    approved_email: string
    created_at: Date | string
  }>(
    `SELECT pc.id, pc.payment_id, pc.kind, pc.from_account_id, pc.to_account_id, pc.reason,
            s.email AS approved_email, pc.created_at
       FROM payment_corrections pc
       JOIN staff_users s ON s.id = pc.approved_by
      WHERE pc.id = $1`,
    [correctionId],
  )
  const row = result.rows[0]
  if (!row) {
    throw new PaymentsOpsError('NOT_FOUND', 'Payment correction not found')
  }
  // Launch: create-as-approved (approvals inbox is B3.03). approved_by is required in DB.
  return {
    id: row.id,
    payment_id: row.payment_id,
    kind: row.kind,
    from_account_id: row.from_account_id,
    to_account_id: row.to_account_id,
    reason: row.reason,
    entered_by: row.approved_email,
    approved_by: row.approved_email,
    approval_status: 'APPROVED',
    created_at: formatTimestamp(row.created_at),
  }
}

async function loadNoteDto(client: SqlClient, noteId: string): Promise<NoteDto> {
  const result = await client.query<{
    id: string
    note_type: 'CREDIT' | 'DEBIT'
    account_id: string
    original_invoice_id: string | null
    late_fee_id: string | null
    reason: string
    amount_kes: string
    approved_email: string
    posted_at: Date | string
  }>(
    `SELECT n.id, n.note_type, n.account_id, n.original_invoice_id, n.late_fee_id, n.reason,
            n.amount_kes::text AS amount_kes, s.email AS approved_email, n.posted_at
       FROM notes n
       JOIN staff_users s ON s.id = n.approved_by
      WHERE n.id = $1`,
    [noteId],
  )
  const row = result.rows[0]
  if (!row) {
    throw new PaymentsOpsError('NOT_FOUND', 'Note not found')
  }
  return {
    id: row.id,
    kind: row.note_type === 'CREDIT' ? 'CREDIT_NOTE' : 'DEBIT_NOTE',
    account_id: row.account_id,
    original_invoice_id: row.original_invoice_id,
    late_fee_id: row.late_fee_id,
    reason: row.reason,
    amount_kes: formatLedgerMoney(parseLedgerMoney(normalizeRaw(row.amount_kes))),
    entered_by: row.approved_email,
    approved_by: row.approved_email,
    approval_status: 'APPROVED',
    posted_at: formatTimestamp(row.posted_at),
  }
}

function normalizeRaw(value: string): string {
  return value.includes('.') ? value : `${value}.00`
}

function formatDateOnly(value: Date | string): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    return value.slice(0, 10)
  }
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new PaymentsOpsError('VALIDATION_FAILED', `Invalid date: ${String(value)}`)
  }
  return date.toISOString().slice(0, 10)
}

/**
 * Post a credit note and run FIFO allocation (prefers original_invoice_id).
 * Caller owns the transaction.
 */
export async function createCreditNote(
  client: SqlClient,
  input: {
    accountId: string
    amountKes: string
    reason: string
    originalInvoiceId?: string | null
    actorEmail: string
    requestId?: string | null
    postedAt?: string | Date
  },
): Promise<NoteDto> {
  const reason = requireReason(input.reason)
  const amountKes = requirePositiveLedgerMoney(input.amountKes)
  await assertAccountExists(client, input.accountId)
  await lockAccount(client, input.accountId)

  if (input.originalInvoiceId) {
    const invoice = await client.query<{ id: string; account_id: string; status: string }>(
      `SELECT id, account_id, status FROM invoices WHERE id = $1`,
      [input.originalInvoiceId],
    )
    const row = invoice.rows[0]
    if (!row || row.status !== 'POSTED') {
      throw new PaymentsOpsError('NOT_FOUND', 'Original invoice not found')
    }
    if (row.account_id !== input.accountId) {
      throw new PaymentsOpsError('VALIDATION_FAILED', 'original_invoice_id must belong to the account')
    }
  }

  const staff = await resolveStaff(client, input.actorEmail)
  const postedAt = input.postedAt ?? new Date()

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO notes (
       note_type, account_id, original_invoice_id, late_fee_id, reason, amount_kes, approved_by, posted_at
     ) VALUES (
       'CREDIT', $1, $2, NULL, $3, $4::numeric, $5, $6::timestamptz
     ) RETURNING id`,
    [
      input.accountId,
      input.originalInvoiceId ?? null,
      reason,
      amountKes,
      staff.id,
      postedAt instanceof Date ? postedAt.toISOString() : postedAt,
    ],
  )
  const noteId = inserted.rows[0]?.id
  if (!noteId) throw new PaymentsOpsError('CONFLICT', 'Credit note could not be created')

  await postLedgerEntry(client, {
    accountId: input.accountId,
    entryType: 'CREDIT_NOTE',
    amountKes: formatLedgerMoney(-parseLedgerMoney(amountKes)),
    referenceType: 'NOTE',
    referenceId: noteId,
    postedAt,
    createdBy: staff.id,
  })
  await allocateAccount(client, input.accountId)

  if (await hasUnallocatedCreditWhileUnpaid(client, input.accountId)) {
    throw new PaymentsOpsError(
      'CONFLICT',
      'Allocation left unallocated credit while an unpaid debit remains (INV-07)',
    )
  }

  await insertAudit(client, {
    staffId: staff.id,
    action: 'note.credit',
    entityType: 'note',
    entityId: noteId,
    reason,
    newValues: {
      account_id: input.accountId,
      amount_kes: amountKes,
      original_invoice_id: input.originalInvoiceId ?? null,
    },
    requestId: input.requestId,
  })

  return loadNoteDto(client, noteId)
}

/**
 * Post a debit note and run FIFO allocation. Caller owns the transaction.
 */
export async function createDebitNote(
  client: SqlClient,
  input: {
    accountId: string
    amountKes: string
    reason: string
    originalInvoiceId?: string | null
    actorEmail: string
    requestId?: string | null
    postedAt?: string | Date
  },
): Promise<NoteDto> {
  const reason = requireReason(input.reason)
  const amountKes = requirePositiveLedgerMoney(input.amountKes)
  await assertAccountExists(client, input.accountId)
  await lockAccount(client, input.accountId)

  if (input.originalInvoiceId) {
    const invoice = await client.query<{ id: string; account_id: string; status: string }>(
      `SELECT id, account_id, status FROM invoices WHERE id = $1`,
      [input.originalInvoiceId],
    )
    const row = invoice.rows[0]
    if (!row || row.status !== 'POSTED') {
      throw new PaymentsOpsError('NOT_FOUND', 'Original invoice not found')
    }
    if (row.account_id !== input.accountId) {
      throw new PaymentsOpsError('VALIDATION_FAILED', 'original_invoice_id must belong to the account')
    }
  }

  const staff = await resolveStaff(client, input.actorEmail)
  const postedAt = input.postedAt ?? new Date()

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO notes (
       note_type, account_id, original_invoice_id, late_fee_id, reason, amount_kes, approved_by, posted_at
     ) VALUES (
       'DEBIT', $1, $2, NULL, $3, $4::numeric, $5, $6::timestamptz
     ) RETURNING id`,
    [
      input.accountId,
      input.originalInvoiceId ?? null,
      reason,
      amountKes,
      staff.id,
      postedAt instanceof Date ? postedAt.toISOString() : postedAt,
    ],
  )
  const noteId = inserted.rows[0]?.id
  if (!noteId) throw new PaymentsOpsError('CONFLICT', 'Debit note could not be created')

  await postLedgerEntry(client, {
    accountId: input.accountId,
    entryType: 'DEBIT_NOTE',
    amountKes,
    referenceType: 'NOTE',
    referenceId: noteId,
    postedAt,
    createdBy: staff.id,
  })
  await allocateAccount(client, input.accountId)

  await insertAudit(client, {
    staffId: staff.id,
    action: 'note.debit',
    entityType: 'note',
    entityId: noteId,
    reason,
    newValues: {
      account_id: input.accountId,
      amount_kes: amountKes,
      original_invoice_id: input.originalInvoiceId ?? null,
    },
    requestId: input.requestId,
  })

  return loadNoteDto(client, noteId)
}

/**
 * REVERSE or REASSIGN a CONFIRMED payment (spec §4 / §7.2).
 * REASSIGN locks both accounts in id order in one statement (INV-07).
 */
export async function createPaymentCorrection(
  client: SqlClient,
  input: {
    paymentId: string
    kind: CorrectionKind
    toAccountId?: string | null
    reason: string
    actorEmail: string
    requestId?: string | null
    now?: Date
  },
): Promise<PaymentCorrectionDto> {
  const reason = requireReason(input.reason)
  if (input.kind !== 'REVERSE' && input.kind !== 'REASSIGN') {
    throw new PaymentsOpsError('VALIDATION_FAILED', 'kind must be REVERSE or REASSIGN')
  }
  if (input.kind === 'REASSIGN' && !input.toAccountId) {
    throw new PaymentsOpsError('VALIDATION_FAILED', 'to_account_id is required for REASSIGN')
  }
  if (input.kind === 'REVERSE' && input.toAccountId) {
    throw new PaymentsOpsError('VALIDATION_FAILED', 'to_account_id is not allowed for REVERSE')
  }

  const payment = await client.query<{
    id: string
    account_id: string | null
    amount_kes: string
    paid_at: Date | string
    status: string
  }>(
    `SELECT id, account_id, amount_kes::text AS amount_kes, paid_at, status
       FROM payments
      WHERE id = $1
      FOR UPDATE`,
    [input.paymentId],
  )
  const row = payment.rows[0]
  if (!row) {
    throw new PaymentsOpsError('NOT_FOUND', 'Payment not found')
  }
  if (row.status === 'REVERSED') {
    throw new PaymentsOpsError('CONFLICT', 'Payment is already REVERSED')
  }
  if (row.status !== 'CONFIRMED' || !row.account_id) {
    throw new PaymentsOpsError('CONFLICT', 'Only CONFIRMED payments with an account can be corrected')
  }

  const fromAccountId = row.account_id
  const toAccountId = input.kind === 'REASSIGN' ? input.toAccountId! : null
  if (toAccountId && toAccountId === fromAccountId) {
    throw new PaymentsOpsError('VALIDATION_FAILED', 'Cannot reassign a payment to the same account')
  }

  if (input.kind === 'REASSIGN') {
    await lockAccounts(client, [fromAccountId, toAccountId!])
  } else {
    await lockAccount(client, fromAccountId)
  }

  const staff = await resolveStaff(client, input.actorEmail)
  const amountWhole = toWholeShillings(row.amount_kes)
  const amountLedger = formatLedgerMoney(parseLedgerMoney(normalizeRaw(row.amount_kes)))
  // Spec §4: available credit is 0 when a correction for this payment exists with
  // created_at >= the PAYMENT entry's posted_at. Keep created_at at/after paid_at
  // so back-dated test clocks and clock skew cannot leave the credit allocatable.
  const requestedAt = input.now ?? new Date()
  const paidAt = row.paid_at instanceof Date ? row.paid_at : new Date(row.paid_at)
  const correctionAt =
    requestedAt.getTime() < paidAt.getTime() ? paidAt : requestedAt

  const correctionInsert = await client.query<{ id: string }>(
    `INSERT INTO payment_corrections (
       payment_id, kind, from_account_id, to_account_id, reason, approved_by, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)
     RETURNING id`,
    [
      row.id,
      input.kind,
      fromAccountId,
      toAccountId,
      reason,
      staff.id,
      correctionAt.toISOString(),
    ],
  )
  const correctionId = correctionInsert.rows[0]?.id
  if (!correctionId) {
    throw new PaymentsOpsError('CONFLICT', 'Payment correction could not be created')
  }

  const creditEntryIds = await loadPaymentCreditEntryIds(client, fromAccountId, row.id)
  await reverseAllocationsForCredits(client, creditEntryIds)

  await postLedgerEntry(client, {
    accountId: fromAccountId,
    entryType: 'PAYMENT_REVERSAL',
    amountKes: amountLedger,
    referenceType: 'PAYMENT_CORRECTION',
    referenceId: correctionId,
    postedAt: correctionAt,
    createdBy: staff.id,
  })

  if (input.kind === 'REVERSE') {
    await client.query(
      `UPDATE payments
          SET status = 'REVERSED', updated_at = now()
        WHERE id = $1`,
      [row.id],
    )
    await allocateAccount(client, fromAccountId)
  } else {
    await client.query(
      `UPDATE payments
          SET account_id = $2, updated_at = now()
        WHERE id = $1`,
      [row.id, toAccountId],
    )
    await allocateAccount(client, fromAccountId)

    await postLedgerEntry(client, {
      accountId: toAccountId!,
      entryType: 'PAYMENT',
      amountKes: formatLedgerMoney(-parseLedgerMoney(amountLedger)),
      referenceType: 'PAYMENT_CORRECTION',
      referenceId: correctionId,
      postedAt: row.paid_at,
      createdBy: staff.id,
    })
    await allocateAccount(client, toAccountId!)
    await insertReceiptNotification(client, toAccountId!, row.id)

    if (await hasUnallocatedCreditWhileUnpaid(client, toAccountId!)) {
      throw new PaymentsOpsError(
        'CONFLICT',
        'Target account allocation left unallocated credit while unpaid (INV-07)',
      )
    }
  }

  if (await hasUnallocatedCreditWhileUnpaid(client, fromAccountId)) {
    throw new PaymentsOpsError(
      'CONFLICT',
      'Source account allocation left unallocated credit while unpaid (INV-07)',
    )
  }

  await insertAudit(client, {
    staffId: staff.id,
    action: input.kind === 'REVERSE' ? 'payment.reverse' : 'payment.reassign',
    entityType: 'payment_correction',
    entityId: correctionId,
    reason,
    oldValues: {
      payment_id: row.id,
      account_id: fromAccountId,
      status: row.status,
      amount_kes: amountWhole,
    },
    newValues: {
      kind: input.kind,
      from_account_id: fromAccountId,
      to_account_id: toAccountId,
      status: input.kind === 'REVERSE' ? 'REVERSED' : 'CONFIRMED',
    },
    requestId: input.requestId,
  })

  return loadCorrectionDto(client, correctionId)
}

/**
 * Late-fee waiver (INV-08): one transaction reverses fee allocations, posts a
 * CREDIT_NOTE with late_fee_id, allocates only to that LATE_FEE, sets WAIVED,
 * then re-runs FIFO so freed credit goes to the oldest unpaid debit.
 */
export async function waiveLateFee(
  client: SqlClient,
  input: {
    lateFeeId: string
    reason: string
    actorEmail: string
    requestId?: string | null
    postedAt?: string | Date
  },
): Promise<LateFeeDto> {
  const reason = requireReason(input.reason)

  const fee = await client.query<{
    id: string
    invoice_id: string
    amount_kes: string
    applied_on: Date | string
    status: 'OPEN' | 'WAIVED'
    account_id: string
  }>(
    `SELECT lf.id, lf.invoice_id, lf.amount_kes::text AS amount_kes, lf.applied_on, lf.status,
            i.account_id
       FROM late_fees lf
       JOIN invoices i ON i.id = lf.invoice_id
      WHERE lf.id = $1
      FOR UPDATE OF lf`,
    [input.lateFeeId],
  )
  const row = fee.rows[0]
  if (!row) {
    throw new PaymentsOpsError('NOT_FOUND', 'Late fee not found')
  }
  if (row.status === 'WAIVED') {
    throw new PaymentsOpsError('CONFLICT', 'Late fee is already WAIVED')
  }

  await lockAccount(client, row.account_id)
  const staff = await resolveStaff(client, input.actorEmail)
  const amountKes = formatLedgerMoney(parseLedgerMoney(normalizeRaw(row.amount_kes)))
  const postedAt = input.postedAt ?? new Date()

  const lateFeeLedger = await client.query<{ id: string }>(
    `SELECT id FROM ledger_entries
      WHERE entry_type = 'LATE_FEE' AND reference_type = 'LATE_FEE' AND reference_id = $1`,
    [row.id],
  )
  const lateFeeEntryId = lateFeeLedger.rows[0]?.id
  if (!lateFeeEntryId) {
    throw new PaymentsOpsError('CONFLICT', 'Late fee has no LATE_FEE ledger entry')
  }

  // (1) reverse allocations still counting towards that LATE_FEE entry
  await reverseAllocationsForDebit(client, lateFeeEntryId)

  // (2) post waiver CREDIT_NOTE and allocate only to that LATE_FEE
  const noteInsert = await client.query<{ id: string }>(
    `INSERT INTO notes (
       note_type, account_id, original_invoice_id, late_fee_id, reason, amount_kes, approved_by, posted_at
     ) VALUES (
       'CREDIT', $1, NULL, $2, $3, $4::numeric, $5, $6::timestamptz
     ) RETURNING id`,
    [
      row.account_id,
      row.id,
      reason,
      amountKes,
      staff.id,
      postedAt instanceof Date ? postedAt.toISOString() : postedAt,
    ],
  )
  const noteId = noteInsert.rows[0]?.id
  if (!noteId) throw new PaymentsOpsError('CONFLICT', 'Waiver credit note could not be created')

  await postLedgerEntry(client, {
    accountId: row.account_id,
    entryType: 'CREDIT_NOTE',
    amountKes: formatLedgerMoney(-parseLedgerMoney(amountKes)),
    referenceType: 'NOTE',
    referenceId: noteId,
    postedAt,
    createdBy: staff.id,
  })

  // (3) set LateFee.status = WAIVED
  await client.query(`UPDATE late_fees SET status = 'WAIVED', updated_at = now() WHERE id = $1`, [
    row.id,
  ])

  // (4) run allocation: waiver targets LATE_FEE first; freed credit then FIFO
  await allocateAccount(client, row.account_id)

  if (await hasUnallocatedCreditWhileUnpaid(client, row.account_id)) {
    throw new PaymentsOpsError(
      'CONFLICT',
      'Waiver allocation left unallocated credit while unpaid (INV-07)',
    )
  }

  await insertAudit(client, {
    staffId: staff.id,
    action: 'late_fee.waive',
    entityType: 'late_fee',
    entityId: row.id,
    reason,
    oldValues: { status: 'OPEN' },
    newValues: { status: 'WAIVED', credit_note_id: noteId, amount_kes: amountKes },
    requestId: input.requestId,
  })

  return {
    id: row.id,
    invoice_id: row.invoice_id,
    account_id: row.account_id,
    amount_kes: amountKes,
    applied_on: formatDateOnly(row.applied_on),
    status: 'WAIVED',
  }
}
