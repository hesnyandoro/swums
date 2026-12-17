/**
 * Atomic M-Pesa payment ingestion (B1.13 / INV-01, spec §5.2).
 *
 * One transaction: lock account (when known), INSERT payment ON CONFLICT DO NOTHING,
 * post PAYMENT ledger + allocate + RECEIPT notification for CONFIRMED matches;
 * UNMATCHED / INTENT_MISMATCH are a single payment insert with no ledger.
 * Callers enqueue the receipt SMS and ack only after this commits.
 */

import {
  allocateAccount,
  lockAccount,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
  type SqlClient,
} from '../ledger'
import {
  normalizeMpesaPhone,
  type ParsedInboxPayload,
  type PaymentMethod,
} from './parse-payload'

export type IngestOutcome =
  | {
      status: 'confirmed'
      paymentId: string
      accountId: string
      inserted: true
      notificationId: string
      duplicate: false
    }
  | {
      status: 'unmatched'
      paymentId: string
      accountId: null
      inserted: true
      notificationId: null
      duplicate: false
      reviewReason: 'INTENT_MISMATCH' | null
    }
  | {
      status: 'duplicate'
      paymentId: string
      inserted: false
      duplicate: true
      notificationId: string | null
      accountId: string | null
    }
  | {
      status: 'stk_no_payment'
      paymentId: null
      inserted: false
      duplicate: false
      notificationId: null
      accountId: null
      intentUpdated: boolean
    }

export type IngestHooks = {
  /** Fault injection: throw to abort before COMMIT (INV-01 rollback tests). */
  afterPaymentInsert?: () => void | Promise<void>
  afterLedgerPost?: () => void | Promise<void>
  afterAllocation?: () => void | Promise<void>
  afterReceiptInsert?: () => void | Promise<void>
}

type MatchResult =
  | { kind: 'matched'; accountId: string }
  | { kind: 'unmatched'; reviewReason: 'INTENT_MISMATCH' | null }
  | { kind: 'stk_intent_only'; intentId: string; accountId: string; failed: boolean }

type IntentRow = {
  id: string
  account_id: string
  amount_kes: string
  phone: string
  status: string
  payment_id: string | null
}

function creditAmount(wholeShillings: string): string {
  return `-${wholeShillingsToLedgerMoney(wholeShillings)}`
}

async function findActiveAccountByNumber(
  client: SqlClient,
  accountNumber: string,
): Promise<string | null> {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM accounts
      WHERE account_number = $1 AND status = 'ACTIVE'`,
    [accountNumber],
  )
  return result.rows[0]?.id ?? null
}

async function loadIntentByCheckout(
  client: SqlClient,
  checkoutRequestId: string,
): Promise<IntentRow | null> {
  const result = await client.query<IntentRow>(
    `SELECT id, account_id, amount_kes::text AS amount_kes, phone, status, payment_id
       FROM payment_intents
      WHERE checkout_request_id = $1`,
    [checkoutRequestId],
  )
  return result.rows[0] ?? null
}

function amountsMatch(intentAmount: string, paidWhole: string): boolean {
  const intent = intentAmount.includes('.') ? intentAmount : `${intentAmount}.00`
  const paid = wholeShillingsToLedgerMoney(paidWhole)
  // Compare numeric text without floats: strip trailing zeros after decimal.
  const norm = (value: string) => {
    const [i, f = ''] = value.split('.')
    return `${i}.${f.padEnd(2, '0').slice(0, 2)}`
  }
  return norm(intent) === norm(paid)
}

async function resolveMatch(
  client: SqlClient,
  parsed: ParsedInboxPayload,
): Promise<{
  method: PaymentMethod
  transactionRef: string | null
  amountKes: string | null
  paidAt: Date | null
  match: MatchResult
  intent: IntentRow | null
}> {
  if (parsed.kind === 'daraja_c2b') {
    if (parsed.method === 'TILL') {
      return {
        method: 'TILL',
        transactionRef: parsed.transactionRef,
        amountKes: parsed.amountKes,
        paidAt: parsed.paidAt,
        match: { kind: 'unmatched', reviewReason: null },
        intent: null,
      }
    }
    if (!parsed.billRef) {
      return {
        method: 'PAYBILL',
        transactionRef: parsed.transactionRef,
        amountKes: parsed.amountKes,
        paidAt: parsed.paidAt,
        match: { kind: 'unmatched', reviewReason: null },
        intent: null,
      }
    }
    const accountId = await findActiveAccountByNumber(client, parsed.billRef)
    return {
      method: 'PAYBILL',
      transactionRef: parsed.transactionRef,
      amountKes: parsed.amountKes,
      paidAt: parsed.paidAt,
      match: accountId
        ? { kind: 'matched', accountId }
        : { kind: 'unmatched', reviewReason: null },
      intent: null,
    }
  }

  // STK
  const intent = await loadIntentByCheckout(client, parsed.checkoutRequestId)
  if (!parsed.hasReceipt || !parsed.payment) {
    return {
      method: 'STK_PUSH',
      transactionRef: null,
      amountKes: null,
      paidAt: null,
      match: intent
        ? {
            kind: 'stk_intent_only',
            intentId: intent.id,
            accountId: intent.account_id,
            failed: parsed.resultCode !== 0,
          }
        : { kind: 'unmatched', reviewReason: null },
      intent,
    }
  }

  if (!intent) {
    return {
      method: 'STK_PUSH',
      transactionRef: parsed.payment.transactionRef,
      amountKes: parsed.payment.amountKes,
      paidAt: parsed.payment.paidAt,
      match: { kind: 'unmatched', reviewReason: null },
      intent: null,
    }
  }

  const phoneOk =
    parsed.payment.phone === null ||
    normalizeMpesaPhone(intent.phone) === parsed.payment.phone
  const amountOk = amountsMatch(intent.amount_kes, parsed.payment.amountKes)
  if (!phoneOk || !amountOk) {
    return {
      method: 'STK_PUSH',
      transactionRef: parsed.payment.transactionRef,
      amountKes: parsed.payment.amountKes,
      paidAt: parsed.payment.paidAt,
      match: { kind: 'unmatched', reviewReason: 'INTENT_MISMATCH' },
      intent,
    }
  }

  return {
    method: 'STK_PUSH',
    transactionRef: parsed.payment.transactionRef,
    amountKes: parsed.payment.amountKes,
    paidAt: parsed.payment.paidAt,
    match: { kind: 'matched', accountId: intent.account_id },
    intent,
  }
}

async function insertPayment(
  client: SqlClient,
  input: {
    accountId: string | null
    amountKes: string
    method: PaymentMethod
    transactionRef: string
    paidAt: Date
    status: 'CONFIRMED' | 'UNMATCHED'
    reviewReason: 'INTENT_MISMATCH' | null
  },
): Promise<{ id: string; inserted: boolean }> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO payments (
       account_id, amount_kes, method, transaction_ref, paid_at, status, review_reason
     ) VALUES ($1, $2::numeric, $3, $4, $5::timestamptz, $6, $7)
     ON CONFLICT (transaction_ref) WHERE transaction_ref IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      input.accountId,
      wholeShillingsToLedgerMoney(input.amountKes),
      input.method,
      input.transactionRef,
      input.paidAt.toISOString(),
      input.status,
      input.reviewReason,
    ],
  )
  if (inserted.rows[0]) {
    return { id: inserted.rows[0].id, inserted: true }
  }
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM payments WHERE transaction_ref = $1`,
    [input.transactionRef],
  )
  const row = existing.rows[0]
  if (!row) {
    throw new Error(`payment conflict without existing row for ${input.transactionRef}`)
  }
  return { id: row.id, inserted: false }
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

/** Daraja 1032 = Request cancelled by user → CANCELLED; other non-zero → FAILED. */
export function stkIntentStatusFromResultCode(
  resultCode: number,
): 'SUCCESS' | 'FAILED' | 'CANCELLED' {
  if (resultCode === 0) return 'SUCCESS'
  if (resultCode === 1032) return 'CANCELLED'
  return 'FAILED'
}

async function updateStkIntent(
  client: SqlClient,
  intent: IntentRow,
  update: {
    status: 'SUCCESS' | 'FAILED' | 'CANCELLED'
    resultCode: string
    paymentId: string | null
  },
): Promise<void> {
  // Late callbacks after EXPIRED (or Query SUCCESS without receipt) still link
  // payment_id and move to SUCCESS so money is never lost (B1.16 / §5.3).
  await client.query(
    `UPDATE payment_intents
        SET status = $2,
            result_code = $3,
            payment_id = COALESCE($4, payment_id),
            updated_at = now()
      WHERE id = $1`,
    [intent.id, update.status, update.resultCode, update.paymentId],
  )
}

/**
 * Run the full ingestion path inside an already-open transaction.
 * Caller owns BEGIN/COMMIT/ROLLBACK and account locking order.
 */
export async function ingestParsedPayment(
  client: SqlClient,
  parsed: ParsedInboxPayload,
  hooks: IngestHooks = {},
): Promise<IngestOutcome> {
  const resolved = await resolveMatch(client, parsed)

  if (resolved.match.kind === 'stk_intent_only') {
    if (resolved.intent && parsed.kind === 'daraja_stk') {
      await updateStkIntent(client, resolved.intent, {
        status: stkIntentStatusFromResultCode(parsed.resultCode),
        resultCode: String(parsed.resultCode),
        paymentId: null,
      })
    }
    return {
      status: 'stk_no_payment',
      paymentId: null,
      inserted: false,
      duplicate: false,
      notificationId: null,
      accountId: null,
      intentUpdated: Boolean(resolved.intent),
    }
  }

  if (!resolved.transactionRef || !resolved.amountKes || !resolved.paidAt) {
    return {
      status: 'stk_no_payment',
      paymentId: null,
      inserted: false,
      duplicate: false,
      notificationId: null,
      accountId: null,
      intentUpdated: false,
    }
  }

  if (resolved.match.kind === 'unmatched') {
    const payment = await insertPayment(client, {
      accountId: null,
      amountKes: resolved.amountKes,
      method: resolved.method,
      transactionRef: resolved.transactionRef,
      paidAt: resolved.paidAt,
      status: 'UNMATCHED',
      reviewReason: resolved.match.reviewReason,
    })
    await hooks.afterPaymentInsert?.()

    if (!payment.inserted) {
      if (resolved.intent && parsed.kind === 'daraja_stk') {
        await updateStkIntent(client, resolved.intent, {
          status: 'SUCCESS',
          resultCode: String(parsed.resultCode),
          paymentId: payment.id,
        })
      }
      return {
        status: 'duplicate',
        paymentId: payment.id,
        inserted: false,
        duplicate: true,
        notificationId: null,
        accountId: null,
      }
    }

    if (resolved.intent && parsed.kind === 'daraja_stk') {
      await updateStkIntent(client, resolved.intent, {
        status: 'SUCCESS',
        resultCode: String(parsed.resultCode),
        paymentId: payment.id,
      })
    }

    return {
      status: 'unmatched',
      paymentId: payment.id,
      accountId: null,
      inserted: true,
      notificationId: null,
      duplicate: false,
      reviewReason: resolved.match.reviewReason,
    }
  }

  // Matched CONFIRMED path
  const accountId = resolved.match.accountId
  await lockAccount(client, accountId)

  const payment = await insertPayment(client, {
    accountId,
    amountKes: resolved.amountKes,
    method: resolved.method,
    transactionRef: resolved.transactionRef,
    paidAt: resolved.paidAt,
    status: 'CONFIRMED',
    reviewReason: null,
  })
  await hooks.afterPaymentInsert?.()

  if (!payment.inserted) {
    // Duplicate TransID: earlier complete payment. Still link STK intent if needed.
    if (resolved.intent && parsed.kind === 'daraja_stk') {
      await updateStkIntent(client, resolved.intent, {
        status: 'SUCCESS',
        resultCode: String(parsed.resultCode),
        paymentId: payment.id,
      })
    }
    const receipt = await client.query<{ id: string }>(
      `SELECT id FROM notifications WHERE payment_id = $1 AND kind = 'RECEIPT'`,
      [payment.id],
    )
    return {
      status: 'duplicate',
      paymentId: payment.id,
      inserted: false,
      duplicate: true,
      notificationId: receipt.rows[0]?.id ?? null,
      accountId,
    }
  }

  await postLedgerEntry(client, {
    accountId,
    entryType: 'PAYMENT',
    amountKes: creditAmount(resolved.amountKes),
    referenceType: 'PAYMENT',
    referenceId: payment.id,
    postedAt: resolved.paidAt,
  })
  await hooks.afterLedgerPost?.()

  await allocateAccount(client, accountId)
  await hooks.afterAllocation?.()

  const notificationId = await insertReceiptNotification(client, accountId, payment.id)
  await hooks.afterReceiptInsert?.()

  if (resolved.intent && parsed.kind === 'daraja_stk') {
    await updateStkIntent(client, resolved.intent, {
      status: 'SUCCESS',
      resultCode: String(parsed.resultCode),
      paymentId: payment.id,
    })
  }

  return {
    status: 'confirmed',
    paymentId: payment.id,
    accountId,
    inserted: true,
    notificationId,
    duplicate: false,
  }
}
