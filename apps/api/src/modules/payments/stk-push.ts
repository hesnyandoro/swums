/**
 * STK Push intent creation and initiate (B1.16 / spec §5.3, Decision D6).
 *
 * Flow: rate-limit open prompts → normalise phone → INSERT intent (before Daraja)
 * → adapter.stkPush → store CheckoutRequestID / MerchantRequestID as PENDING.
 * Custom/partial amounts and any valid Kenyan phone are allowed (D6).
 */

import type { PaymentIntentDisplay, PaymentIntentStatus } from '@swums/api-contract'
import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger/types'
import {
  createDarajaStkClient,
  DarajaClientError,
  type DarajaEnv,
  type DarajaStkClient,
  resolveStkCallbackUrl,
} from './daraja-client'
import { InvalidKenyaMsisdnError, normalizeKenyaMsisdn } from './phone'

/** Intent TTL and Query/EXPIRED timings (spec §5.3 assumptions). */
export const STK_INTENT_TTL_MS = 15 * 60_000
export const STK_QUERY_FIRST_AFTER_MS = 60_000
export const STK_QUERY_RETRY_AFTER_MS = [60_000, 120_000, 300_000, 600_000] as const

export type IntentStatus = PaymentIntentStatus

export type PaymentIntentRow = {
  id: string
  account_id: string
  amount_kes: string
  phone: string
  checkout_request_id: string
  merchant_request_id: string | null
  status: IntentStatus
  result_code: string | null
  payment_id: string | null
  created_at: Date
  expires_at: Date
  query_attempts: number
}

export type PaymentIntentApi = {
  id: string
  account_id: string
  amount_kes: string
  status: IntentStatus
  display: PaymentIntentDisplay
  result_code: string | null
  payment_id: string | null
  created_at: string
  expires_at: string
}

export class StkPushError extends Error {
  readonly code:
    | 'RATE_LIMITED'
    | 'VALIDATION_FAILED'
    | 'NOT_FOUND'
    | 'FORBIDDEN'
    | 'SERVICE_UNAVAILABLE'
    | 'CONFLICT'

  constructor(
    code: StkPushError['code'],
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'StkPushError'
    this.code = code
  }
}

/**
 * Portal display (spec §5.3): "confirmed" only with payment_id;
 * SUCCESS without one is "confirming".
 */
export function paymentIntentDisplay(
  status: IntentStatus,
  paymentId: string | null,
): PaymentIntentDisplay {
  if (status === 'SUCCESS') {
    return paymentId ? 'CONFIRMED' : 'CONFIRMING'
  }
  if (status === 'INITIATED' || status === 'PENDING') return 'PENDING'
  if (status === 'FAILED') return 'FAILED'
  if (status === 'CANCELLED') return 'CANCELLED'
  return 'EXPIRED'
}

export function toPaymentIntentApi(row: PaymentIntentRow): PaymentIntentApi {
  return {
    id: row.id,
    account_id: row.account_id,
    amount_kes: wholeShillingsFromNumeric(row.amount_kes),
    status: row.status,
    display: paymentIntentDisplay(row.status, row.payment_id),
    result_code: row.result_code,
    payment_id: row.payment_id,
    created_at: toOffsetIso(row.created_at),
    expires_at: toOffsetIso(row.expires_at),
  }
}

function wholeShillingsFromNumeric(value: string): string {
  const [i] = value.split('.')
  return i && i.length > 0 ? i : value
}

/** ISO-8601 with an explicit offset (TimestampSchema rejects zone-less local times). */
export function toOffsetIso(value: Date): string {
  return value.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function localCheckoutPlaceholder(intentId: string): string {
  return `local:${intentId.replace(/-/g, '')}`
}

export type InitiateStkPushInput = {
  accountId: string
  customerId: string
  amountKes: string
  /** Optional; defaults to the customer's verified sign-in phone. */
  phone?: string | null
  defaultPhone: string
  accountNumber: string
  clock: Clock
  daraja: DarajaStkClient
  callbackUrl: string
}

export type InitiateStkPushResult = {
  intent: PaymentIntentRow
  api: PaymentIntentApi
}

async function loadAccountForCustomer(
  client: SqlClient,
  accountId: string,
  customerId: string,
): Promise<{ id: string; account_number: string; customer_id: string } | null> {
  const result = await client.query<{
    id: string
    account_number: string
    customer_id: string
  }>(
    `SELECT id, account_number, customer_id FROM accounts
      WHERE id = $1 AND status = 'ACTIVE'`,
    [accountId],
  )
  const row = result.rows[0]
  if (!row || row.customer_id !== customerId) return null
  return row
}

async function findOpenIntent(
  client: SqlClient,
  accountId: string,
  now: Date,
): Promise<PaymentIntentRow | null> {
  const result = await client.query<RawIntentRow>(
    `SELECT id, account_id, amount_kes::text AS amount_kes, phone,
            checkout_request_id, merchant_request_id, status, result_code,
            payment_id, created_at, expires_at, query_attempts
       FROM payment_intents
      WHERE account_id = $1
        AND status IN ('INITIATED', 'PENDING')
        AND expires_at > $2::timestamptz
      ORDER BY created_at DESC
      LIMIT 1`,
    [accountId, now.toISOString()],
  )
  return result.rows[0] ? mapIntentRow(result.rows[0]) : null
}

type RawIntentRow = {
  id: string
  account_id: string
  amount_kes: string
  phone: string
  checkout_request_id: string
  merchant_request_id: string | null
  status: string
  result_code: string | null
  payment_id: string | null
  created_at: Date | string
  expires_at: Date | string
  query_attempts: number
}

function mapIntentRow(row: RawIntentRow): PaymentIntentRow {
  return {
    id: row.id,
    account_id: row.account_id,
    amount_kes: row.amount_kes,
    phone: row.phone,
    checkout_request_id: row.checkout_request_id,
    merchant_request_id: row.merchant_request_id,
    status: row.status as IntentStatus,
    result_code: row.result_code,
    payment_id: row.payment_id,
    created_at: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
    expires_at: row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at),
    query_attempts: Number(row.query_attempts ?? 0),
  }
}

export async function loadPaymentIntent(
  client: SqlClient,
  intentId: string,
): Promise<PaymentIntentRow | null> {
  const result = await client.query<RawIntentRow>(
    `SELECT id, account_id, amount_kes::text AS amount_kes, phone,
            checkout_request_id, merchant_request_id, status, result_code,
            payment_id, created_at, expires_at, query_attempts
       FROM payment_intents WHERE id = $1`,
    [intentId],
  )
  return result.rows[0] ? mapIntentRow(result.rows[0]) : null
}

export async function loadPaymentIntentForCustomer(
  client: SqlClient,
  intentId: string,
  customerId: string,
): Promise<PaymentIntentRow | null> {
  const result = await client.query<RawIntentRow>(
    `SELECT pi.id, pi.account_id, pi.amount_kes::text AS amount_kes, pi.phone,
            pi.checkout_request_id, pi.merchant_request_id, pi.status, pi.result_code,
            pi.payment_id, pi.created_at, pi.expires_at, pi.query_attempts
       FROM payment_intents pi
       JOIN accounts a ON a.id = pi.account_id
      WHERE pi.id = $1 AND a.customer_id = $2`,
    [intentId, customerId],
  )
  return result.rows[0] ? mapIntentRow(result.rows[0]) : null
}

/**
 * Create the PaymentIntent then call Daraja. Duplicate open prompts → RATE_LIMITED.
 *
 * Owns its own short transactions: the INITIATED row is committed before the
 * Daraja call so a Worker crash still leaves a rate-limiting intent, and a
 * Daraja failure can persist FAILED without an outer ROLLBACK wiping it.
 */
export async function initiateStkPush(
  client: SqlClient,
  input: InitiateStkPushInput,
): Promise<InitiateStkPushResult> {
  if (!/^[1-9][0-9]*$/.test(input.amountKes)) {
    throw new StkPushError('VALIDATION_FAILED', 'amount_kes must be a positive whole-shilling amount')
  }

  const account = await loadAccountForCustomer(client, input.accountId, input.customerId)
  if (!account) {
    throw new StkPushError('NOT_FOUND', 'Account not found')
  }

  const now = input.clock.now()

  let phone: string
  try {
    phone = normalizeKenyaMsisdn(input.phone?.trim() ? input.phone : input.defaultPhone)
  } catch (error) {
    if (error instanceof InvalidKenyaMsisdnError) {
      throw new StkPushError('VALIDATION_FAILED', error.message)
    }
    throw error
  }

  const expiresAt = new Date(now.getTime() + STK_INTENT_TTL_MS)
  const bootstrapId = crypto.randomUUID()
  const placeholder = localCheckoutPlaceholder(bootstrapId)

  await client.query('BEGIN')
  let intent: PaymentIntentRow
  try {
    const open = await findOpenIntent(client, account.id, now)
    if (open) {
      throw new StkPushError('RATE_LIMITED', 'Wait for the current M-Pesa prompt to finish')
    }

    const inserted = await client.query<RawIntentRow>(
      `INSERT INTO payment_intents (
         id, account_id, amount_kes, phone, checkout_request_id, merchant_request_id,
         status, expires_at, created_at, updated_at, query_attempts
       ) VALUES (
         $1::uuid, $2, $3::numeric, $4, $5, NULL,
         'INITIATED', $6::timestamptz, $7::timestamptz, $7::timestamptz, 0
       )
       RETURNING id, account_id, amount_kes::text AS amount_kes, phone,
                 checkout_request_id, merchant_request_id, status, result_code,
                 payment_id, created_at, expires_at, query_attempts`,
      [
        bootstrapId,
        account.id,
        `${input.amountKes}.00`,
        phone,
        placeholder,
        expiresAt.toISOString(),
        now.toISOString(),
      ],
    )
    intent = mapIntentRow(inserted.rows[0]!)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }

  let push
  try {
    push = await input.daraja.stkPush({
      amountKes: input.amountKes,
      phone,
      accountReference: account.account_number,
      transactionDesc: 'Water bill',
      callbackUrl: input.callbackUrl,
      clientCorrelationId: intent.id,
    })
  } catch (error) {
    const message =
      error instanceof DarajaClientError ? error.message : 'STK Push initiate failed'
    const failedAt = input.clock.now()
    await client.query(
      `UPDATE payment_intents
          SET status = 'FAILED',
              result_code = $2,
              updated_at = $3::timestamptz
        WHERE id = $1`,
      [
        intent.id,
        error instanceof DarajaClientError ? error.code : 'STK_PUSH_FAILED',
        failedAt.toISOString(),
      ],
    )
    throw new StkPushError('SERVICE_UNAVAILABLE', message, { cause: error })
  }

  const updated = await client.query<RawIntentRow>(
    `UPDATE payment_intents
        SET checkout_request_id = $2,
            merchant_request_id = $3,
            status = 'PENDING',
            updated_at = $4::timestamptz
      WHERE id = $1
      RETURNING id, account_id, amount_kes::text AS amount_kes, phone,
                checkout_request_id, merchant_request_id, status, result_code,
                payment_id, created_at, expires_at, query_attempts`,
    [intent.id, push.checkoutRequestId, push.merchantRequestId, input.clock.now().toISOString()],
  )
  const pending = mapIntentRow(updated.rows[0]!)
  return { intent: pending, api: toPaymentIntentApi(pending) }
}
export type StkPushDeps = {
  clock: Clock
  daraja: DarajaStkClient
  callbackUrl: string
}

export function resolveStkPushDeps(
  env: DarajaEnv & { DARAJA_STK_CALLBACK_TOKEN?: string },
  options: {
    clock: Clock
    daraja?: DarajaStkClient
    callbackUrl?: string
  },
): StkPushDeps {
  const daraja = options.daraja ?? createDarajaStkClient(env, { now: () => options.clock.now() })
  let callbackUrl = options.callbackUrl
  if (!callbackUrl) {
    const mode = (env.PAYMENTS_MODE ?? 'mock').trim().toLowerCase()
    if (mode === 'mock' || mode === 'phase1-stub') {
      callbackUrl = 'https://swums.example/cb/daraja/stk/test-token-not-real'
    } else {
      callbackUrl = resolveStkCallbackUrl(env)
    }
  }
  return { clock: options.clock, daraja, callbackUrl }
}
