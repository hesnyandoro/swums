/**
 * Unmatched assign / dismiss and manual CASH & BANK entry (B1.15, spec §4, §5.2, §5.3).
 *
 * Assign and manual entry post ledger + FIFO allocation + unique RECEIPT in one
 * transaction (same path as B1.13 CONFIRMED ingest). INTENT_MISMATCH stays
 * UNMATCHED until assigned; dismiss keeps status UNMATCHED under the Dismissed filter
 * and the row can still be assigned later (spec §4).
 */

import {
  allocateAccount,
  lockAccount,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
  type SqlClient,
} from '../ledger'

export type PaymentMethod = 'PAYBILL' | 'TILL' | 'STK_PUSH' | 'CASH' | 'BANK'
export type PaymentStatus = 'UNMATCHED' | 'CONFIRMED' | 'REVERSED'
export type PaymentReviewReason = 'INTENT_MISMATCH'

export type PaymentDto = {
  id: string
  account_id: string | null
  amount_kes: string
  method: PaymentMethod
  transaction_ref: string | null
  /** Not persisted on payments yet; reserved for payer-typed BillRef display. */
  bill_ref: string | null
  paid_at: string
  status: PaymentStatus
  review_reason: PaymentReviewReason | null
  entered_by: string | null
  dismissed_at: string | null
  dismissed_by: string | null
  dismiss_reason: string | null
}

export type ListPaymentsQuery = {
  limit?: number
  cursor?: string
  status?: PaymentStatus
  dismissed?: boolean
  method?: PaymentMethod
  from?: string
  to?: string
}

export type ListPaymentsResult = {
  items: PaymentDto[]
  next_cursor: string | null
}

export class PaymentsOpsError extends Error {
  readonly code: 'NOT_FOUND' | 'CONFLICT' | 'VALIDATION_FAILED' | 'DATABASE_UNAVAILABLE'

  constructor(
    code: PaymentsOpsError['code'],
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'PaymentsOpsError'
    this.code = code
  }
}

type PaymentRow = {
  id: string
  account_id: string | null
  amount_kes: string
  method: PaymentMethod
  transaction_ref: string | null
  paid_at: Date | string
  status: PaymentStatus
  review_reason: PaymentReviewReason | null
  entered_by_email: string | null
  dismissed_at: Date | string | null
  dismissed_by_email: string | null
  dismiss_reason: string | null
}

function creditAmount(wholeShillings: string): string {
  return `-${wholeShillingsToLedgerMoney(wholeShillings)}`
}

/** NUMERIC(14,2) whole-shilling payments → API WholeShillings ("720.00" → "720"). */
export function toWholeShillings(amountKes: string): string {
  const match = /^(0|[1-9]\d*)(?:\.0{1,2})?$/.exec(amountKes)
  if (!match || match[1] === undefined) {
    throw new PaymentsOpsError(
      'VALIDATION_FAILED',
      `amount_kes must be whole shillings, got '${amountKes}'`,
    )
  }
  return match[1]
}

export function formatTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new PaymentsOpsError('VALIDATION_FAILED', `Invalid timestamp: ${String(value)}`)
  }
  return date.toISOString().replace(/\.000Z$/, 'Z')
}

function rowToDto(row: PaymentRow): PaymentDto {
  return {
    id: row.id,
    account_id: row.account_id,
    amount_kes: toWholeShillings(row.amount_kes),
    method: row.method,
    transaction_ref: row.transaction_ref,
    bill_ref: null,
    paid_at: formatTimestamp(row.paid_at),
    status: row.status,
    review_reason: row.review_reason,
    entered_by: row.entered_by_email,
    dismissed_at: row.dismissed_at ? formatTimestamp(row.dismissed_at) : null,
    dismissed_by: row.dismissed_by_email,
    dismiss_reason: row.dismiss_reason,
  }
}

const PAYMENT_SELECT = `
  SELECT p.id,
         p.account_id,
         p.amount_kes::text AS amount_kes,
         p.method,
         p.transaction_ref,
         p.paid_at,
         p.status,
         p.review_reason,
         entered.email AS entered_by_email,
         p.dismissed_at,
         dismissed.email AS dismissed_by_email,
         p.dismiss_reason
    FROM payments p
    LEFT JOIN staff_users entered ON entered.id = p.entered_by
    LEFT JOIN staff_users dismissed ON dismissed.id = p.dismissed_by
`

async function loadPayment(client: SqlClient, paymentId: string): Promise<PaymentDto | null> {
  const result = await client.query<PaymentRow>(`${PAYMENT_SELECT} WHERE p.id = $1`, [paymentId])
  const row = result.rows[0]
  return row ? rowToDto(row) : null
}

async function resolveStaffId(client: SqlClient, email: string): Promise<string> {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM staff_users WHERE email = lower($1) AND active = true`,
    [email],
  )
  const row = result.rows[0]
  if (!row) {
    throw new PaymentsOpsError('VALIDATION_FAILED', `Active staff user not found for ${email}`)
  }
  return row.id
}

async function insertReceiptNotification(
  client: SqlClient,
  accountId: string,
  paymentId: string,
): Promise<string> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO notifications (account_id, kind, channel, status, payment_id)
     VALUES ($1, 'RECEIPT', 'SMS', 'PENDING', $2)
     ON CONFLICT (payment_id) WHERE kind = 'RECEIPT' AND payment_id IS NOT NULL
     DO NOTHING
     RETURNING id`,
    [accountId, paymentId],
  )
  if (inserted.rows[0]) return inserted.rows[0].id

  const existing = await client.query<{ id: string }>(
    `SELECT id FROM notifications WHERE payment_id = $1 AND kind = 'RECEIPT'`,
    [paymentId],
  )
  const row = existing.rows[0]
  if (!row) {
    throw new Error(`receipt notification missing for payment ${paymentId}`)
  }
  return row.id
}

async function insertAudit(
  client: SqlClient,
  input: {
    staffId: string
    action: string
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
       'STAFF', $1, $2, 'payment', $3, $4, $5::jsonb, $6::jsonb, $7
     )`,
    [
      input.staffId,
      input.action,
      input.entityId,
      input.reason ?? null,
      input.oldValues ? JSON.stringify(input.oldValues) : null,
      input.newValues ? JSON.stringify(input.newValues) : null,
      input.requestId ?? null,
    ],
  )
}

type CursorPayload = { paid_at: string; id: string }

function encodeCursor(paidAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ paid_at: paidAt, id } satisfies CursorPayload), 'utf8').toString(
    'base64url',
  )
}

function decodeCursor(cursor: string): CursorPayload {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof (parsed as CursorPayload).paid_at !== 'string' ||
      typeof (parsed as CursorPayload).id !== 'string'
    ) {
      throw new Error('shape')
    }
    return parsed as CursorPayload
  } catch (error) {
    throw new PaymentsOpsError('VALIDATION_FAILED', 'Invalid pagination cursor', { cause: error })
  }
}

/**
 * List payments for the admin unmatched queue and related filters.
 * INTENT_MISMATCH rows are status UNMATCHED with review_reason set.
 */
export async function listPayments(
  client: SqlClient,
  query: ListPaymentsQuery,
): Promise<ListPaymentsResult> {
  const limit = query.limit ?? 50
  const params: unknown[] = []
  const where: string[] = []

  if (query.status) {
    params.push(query.status)
    where.push(`p.status = $${params.length}`)
  }
  if (query.method) {
    params.push(query.method)
    where.push(`p.method = $${params.length}`)
  }
  if (query.dismissed === true) {
    where.push('p.dismissed_at IS NOT NULL')
  } else if (query.dismissed === false) {
    where.push('p.dismissed_at IS NULL')
  }
  if (query.from) {
    params.push(query.from)
    where.push(`(p.paid_at AT TIME ZONE 'Africa/Nairobi')::date >= $${params.length}::date`)
  }
  if (query.to) {
    params.push(query.to)
    where.push(`(p.paid_at AT TIME ZONE 'Africa/Nairobi')::date <= $${params.length}::date`)
  }
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor)
    params.push(cursor.paid_at, cursor.id)
    where.push(
      `(p.paid_at, p.id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
    )
  }

  params.push(limit + 1)
  const sql = `${PAYMENT_SELECT}
    ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY p.paid_at ASC, p.id ASC
    LIMIT $${params.length}`

  const result = await client.query<PaymentRow>(sql, params)
  const hasMore = result.rows.length > limit
  const pageRows = hasMore ? result.rows.slice(0, limit) : result.rows
  const items = pageRows.map(rowToDto)
  const last = pageRows.at(-1)
  return {
    items,
    next_cursor: hasMore && last ? encodeCursor(formatTimestamp(last.paid_at), last.id) : null,
  }
}

async function lockPaymentForUpdate(
  client: SqlClient,
  paymentId: string,
): Promise<{
  id: string
  account_id: string | null
  amount_kes: string
  method: PaymentMethod
  transaction_ref: string | null
  paid_at: Date | string
  status: PaymentStatus
  review_reason: PaymentReviewReason | null
  dismissed_at: Date | string | null
  dismiss_reason: string | null
}> {
  const result = await client.query<{
    id: string
    account_id: string | null
    amount_kes: string
    method: PaymentMethod
    transaction_ref: string | null
    paid_at: Date | string
    status: PaymentStatus
    review_reason: PaymentReviewReason | null
    dismissed_at: Date | string | null
    dismiss_reason: string | null
  }>(
    `SELECT id, account_id, amount_kes::text AS amount_kes, method, transaction_ref, paid_at,
            status, review_reason, dismissed_at, dismiss_reason
       FROM payments
      WHERE id = $1
      FOR UPDATE`,
    [paymentId],
  )
  const row = result.rows[0]
  if (!row) {
    throw new PaymentsOpsError('NOT_FOUND', 'Payment not found')
  }
  return row
}

/**
 * Assign an UNMATCHED (including INTENT_MISMATCH / dismissed) payment to an account.
 * Caller owns BEGIN/COMMIT. Locks payment then account; posts ledger + allocate + receipt + audit.
 */
export async function assignUnmatchedPayment(
  client: SqlClient,
  input: {
    paymentId: string
    accountId: string
    actorEmail: string
    requestId?: string | null
  },
): Promise<PaymentDto> {
  const payment = await lockPaymentForUpdate(client, input.paymentId)
  if (payment.status !== 'UNMATCHED') {
    throw new PaymentsOpsError(
      'CONFLICT',
      payment.status === 'REVERSED'
        ? 'Payment is REVERSED and cannot be assigned'
        : 'Payment is already assigned',
    )
  }

  await lockAccount(client, input.accountId)
  const staffId = await resolveStaffId(client, input.actorEmail)
  const amountWhole = toWholeShillings(payment.amount_kes)

  const updated = await client.query<{ id: string }>(
    `UPDATE payments
        SET account_id = $2,
            status = 'CONFIRMED',
            dismissed_at = NULL,
            dismissed_by = NULL,
            dismiss_reason = NULL,
            updated_at = now()
      WHERE id = $1
      RETURNING id`,
    [payment.id, input.accountId],
  )
  if (!updated.rows[0]) {
    throw new PaymentsOpsError('CONFLICT', 'Payment could not be assigned')
  }

  await postLedgerEntry(client, {
    accountId: input.accountId,
    entryType: 'PAYMENT',
    amountKes: creditAmount(amountWhole),
    referenceType: 'PAYMENT',
    referenceId: payment.id,
    postedAt: payment.paid_at,
    createdBy: staffId,
  })

  await allocateAccount(client, input.accountId)
  await insertReceiptNotification(client, input.accountId, payment.id)

  await insertAudit(client, {
    staffId,
    action: 'payment.assign',
    entityId: payment.id,
    reason: `Assigned to account ${input.accountId}`,
    oldValues: {
      status: payment.status,
      account_id: payment.account_id,
      review_reason: payment.review_reason,
      dismissed_at: payment.dismissed_at ? formatTimestamp(payment.dismissed_at) : null,
    },
    newValues: {
      status: 'CONFIRMED',
      account_id: input.accountId,
    },
    requestId: input.requestId,
  })

  const dto = await loadPayment(client, payment.id)
  if (!dto) throw new PaymentsOpsError('NOT_FOUND', 'Payment not found after assign')
  return dto
}

/**
 * Dismiss an UNMATCHED payment with a required reason. Status stays UNMATCHED.
 * Caller owns BEGIN/COMMIT.
 */
export async function dismissUnmatchedPayment(
  client: SqlClient,
  input: {
    paymentId: string
    reason: string
    actorEmail: string
    requestId?: string | null
    now?: Date
  },
): Promise<PaymentDto> {
  const reason = input.reason.trim()
  if (reason.length < 3) {
    throw new PaymentsOpsError('VALIDATION_FAILED', 'Dismiss reason is required')
  }

  const payment = await lockPaymentForUpdate(client, input.paymentId)
  if (payment.status !== 'UNMATCHED') {
    throw new PaymentsOpsError('CONFLICT', 'Only UNMATCHED payments can be dismissed')
  }
  if (payment.dismissed_at) {
    throw new PaymentsOpsError('CONFLICT', 'Payment is already dismissed')
  }

  const staffId = await resolveStaffId(client, input.actorEmail)
  const dismissedAt = input.now ?? new Date()

  await client.query(
    `UPDATE payments
        SET dismissed_at = $2::timestamptz,
            dismissed_by = $3,
            dismiss_reason = $4,
            updated_at = now()
      WHERE id = $1`,
    [payment.id, dismissedAt.toISOString(), staffId, reason],
  )

  await insertAudit(client, {
    staffId,
    action: 'payment.dismiss',
    entityId: payment.id,
    reason,
    oldValues: { dismissed_at: null },
    newValues: {
      dismissed_at: formatTimestamp(dismissedAt),
      dismiss_reason: reason,
    },
    requestId: input.requestId,
  })

  const dto = await loadPayment(client, payment.id)
  if (!dto) throw new PaymentsOpsError('NOT_FOUND', 'Payment not found after dismiss')
  return dto
}

export type ManualPaymentInput = {
  accountId: string
  amountKes: string
  method: 'CASH' | 'BANK'
  paidAt: string
  reference?: string
  actorEmail: string
  requestId?: string | null
}

export type ManualPaymentResult = {
  payment: PaymentDto
  created: boolean
}

/**
 * Manual CASH or BANK entry. Idempotent on transaction_ref when reference is set.
 * Caller owns BEGIN/COMMIT. Posts ledger + allocate + receipt + audit on insert.
 */
export async function createManualPayment(
  client: SqlClient,
  input: ManualPaymentInput,
): Promise<ManualPaymentResult> {
  if (!/^(0|[1-9]\d*)$/.test(input.amountKes) || input.amountKes === '0') {
    throw new PaymentsOpsError('VALIDATION_FAILED', 'amount_kes must be a positive whole-shilling amount')
  }
  if (input.method !== 'CASH' && input.method !== 'BANK') {
    throw new PaymentsOpsError('VALIDATION_FAILED', 'method must be CASH or BANK')
  }

  const reference = input.reference?.trim() || null
  if (reference !== null && reference.length === 0) {
    throw new PaymentsOpsError('VALIDATION_FAILED', 'reference must not be blank')
  }

  await lockAccount(client, input.accountId)
  const staffId = await resolveStaffId(client, input.actorEmail)
  const amountLedger = wholeShillingsToLedgerMoney(input.amountKes)

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO payments (
       account_id, amount_kes, method, transaction_ref, paid_at, status, entered_by
     ) VALUES ($1, $2::numeric, $3, $4, $5::timestamptz, 'CONFIRMED', $6)
     ON CONFLICT (transaction_ref) WHERE transaction_ref IS NOT NULL DO NOTHING
     RETURNING id`,
    [input.accountId, amountLedger, input.method, reference, input.paidAt, staffId],
  )

  if (!inserted.rows[0]) {
    if (!reference) {
      throw new PaymentsOpsError('CONFLICT', 'Manual payment insert conflicted without a reference')
    }
    const existing = await client.query<{
      id: string
      account_id: string | null
      amount_kes: string
      method: string
      status: string
    }>(
      `SELECT id, account_id, amount_kes::text AS amount_kes, method, status
         FROM payments WHERE transaction_ref = $1`,
      [reference],
    )
    const row = existing.rows[0]
    if (!row) {
      throw new PaymentsOpsError('CONFLICT', 'Duplicate reference without existing payment')
    }
    if (
      row.account_id !== input.accountId ||
      toWholeShillings(row.amount_kes) !== input.amountKes ||
      row.method !== input.method
    ) {
      throw new PaymentsOpsError(
        'CONFLICT',
        'transaction_ref already used by a different payment',
      )
    }
    const dto = await loadPayment(client, row.id)
    if (!dto) throw new PaymentsOpsError('NOT_FOUND', 'Existing payment not found')
    return { payment: dto, created: false }
  }

  const paymentId = inserted.rows[0].id

  await postLedgerEntry(client, {
    accountId: input.accountId,
    entryType: 'PAYMENT',
    amountKes: creditAmount(input.amountKes),
    referenceType: 'PAYMENT',
    referenceId: paymentId,
    postedAt: input.paidAt,
    createdBy: staffId,
  })
  await allocateAccount(client, input.accountId)
  await insertReceiptNotification(client, input.accountId, paymentId)

  await insertAudit(client, {
    staffId,
    action: 'payment.manual_entry',
    entityId: paymentId,
    reason: `${input.method} entry`,
    newValues: {
      account_id: input.accountId,
      amount_kes: input.amountKes,
      method: input.method,
      transaction_ref: reference,
      paid_at: input.paidAt,
    },
    requestId: input.requestId,
  })

  const dto = await loadPayment(client, paymentId)
  if (!dto) throw new PaymentsOpsError('NOT_FOUND', 'Payment not found after create')
  return { payment: dto, created: true }
}

/** Run work inside BEGIN/COMMIT with ROLLBACK on error. */
export async function withPaymentsTransaction<T>(
  client: SqlClient,
  work: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN')
  try {
    const result = await work()
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
}
