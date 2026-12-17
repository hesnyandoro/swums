/**
 * B2.04 Paybill statement import and reconciliation (INV-13).
 *
 * Matches statement rows to PAYBILL / STK_PUSH payments by transaction_ref,
 * stamps reconciled_at + statement_id atomically, and lists differences.
 * CASH, BANK and TILL are strictly excluded from matching and differences.
 */

import { createHash } from 'node:crypto'
import type { Clock } from '../../clock'
import { StatementCsvError, parsePaybillStatementCsv, type ParsedStatementRow } from './csv'
import {
  EXCLUDED_METHODS,
  RECONCILABLE_METHODS,
  ReconciliationError,
  type ReconciliationDifferenceDto,
  type ReconciliationDto,
  type ReconciliationSide,
  type ReconcilableMethod,
  type SqlClient,
  type StatementImportDto,
  type StatementImportResult,
} from './types'

type StatementImportRow = {
  id: string
  imported_at: Date | string
  imported_by_email: string
  covered_through: string
  row_count: number
  difference_count: number
}

type PaymentMatchRow = {
  id: string
  amount_kes: string
  method: string
  transaction_ref: string
  paid_at: Date | string
  status: string
  reconciled_at: Date | string | null
  statement_id: string | null
}

function formatTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new ReconciliationError('VALIDATION_FAILED', `Invalid timestamp: ${String(value)}`)
  }
  return date.toISOString().replace(/\.000Z$/, 'Z')
}

function toWholeShillings(amountKes: string): string {
  const match = /^(0|[1-9]\d*)(?:\.0{1,2})?$/.exec(amountKes)
  if (!match || match[1] === undefined) {
    throw new ReconciliationError(
      'VALIDATION_FAILED',
      `amount_kes must be whole shillings, got '${amountKes}'`,
    )
  }
  return match[1]
}

function formatCoveredThrough(value: string | Date): string {
  if (typeof value === 'string') {
    // node-pg may return DATE as YYYY-MM-DD already.
    const day = value.slice(0, 10)
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) return day
  }
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new ReconciliationError('VALIDATION_FAILED', `Invalid covered_through: ${String(value)}`)
  }
  // DATE columns are calendar dates; use UTC parts from the driver Date.
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function rowToStatementDto(row: StatementImportRow): StatementImportDto {
  return {
    id: row.id,
    imported_at: formatTimestamp(row.imported_at),
    imported_by: row.imported_by_email,
    covered_through: formatCoveredThrough(row.covered_through),
    row_count: Number(row.row_count),
    difference_count: Number(row.difference_count),
  }
}

function contentHash(csv: string): string {
  // Normalise newlines so Windows/Unix uploads of the same file collide.
  const normalised = csv.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  return createHash('sha256').update(normalised, 'utf8').digest('hex')
}

async function resolveStaffId(client: SqlClient, email: string): Promise<string> {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM staff_users WHERE email = lower($1) AND active = true`,
    [email],
  )
  const row = result.rows[0]
  if (!row) {
    throw new ReconciliationError('VALIDATION_FAILED', `Active staff user not found for ${email}`)
  }
  return row.id
}

async function loadStatement(
  client: SqlClient,
  statementId: string,
): Promise<StatementImportDto | null> {
  const result = await client.query<StatementImportRow>(
    `SELECT s.id,
            s.imported_at,
            u.email AS imported_by_email,
            s.covered_through::text AS covered_through,
            s.row_count,
            s.difference_count
       FROM statement_imports s
       JOIN staff_users u ON u.id = s.imported_by
      WHERE s.id = $1`,
    [statementId],
  )
  const row = result.rows[0]
  return row ? rowToStatementDto(row) : null
}

function differenceDto(input: {
  side: ReconciliationSide
  transactionRef: string
  amountKes: string
  paidAt: Date | string
  method: ReconcilableMethod
  paymentId: string | null
}): ReconciliationDifferenceDto {
  return {
    side: input.side,
    transaction_ref: input.transactionRef,
    amount_kes: toWholeShillings(input.amountKes),
    paid_at: formatTimestamp(input.paidAt),
    method: input.method,
    payment_id: input.paymentId,
  }
}

function isReconcilableMethod(method: string): method is ReconcilableMethod {
  return (RECONCILABLE_METHODS as readonly string[]).includes(method)
}

function isExcludedMethod(method: string): boolean {
  return (EXCLUDED_METHODS as readonly string[]).includes(method)
}

/**
 * Build differences and stamp matches for one imported statement.
 * INV-13: never match or list CASH / BANK / TILL.
 */
async function matchAndDiff(
  client: SqlClient,
  input: {
    statementId: string
    coveredThrough: string
    rows: ParsedStatementRow[]
    clock: Clock
  },
): Promise<{ matched: number; differences: ReconciliationDifferenceDto[] }> {
  const refs = input.rows.map((r) => r.transactionRef)
  const paymentsByRef = new Map<string, PaymentMatchRow>()

  if (refs.length > 0) {
    const found = await client.query<PaymentMatchRow>(
      `SELECT id,
              amount_kes::text AS amount_kes,
              method,
              transaction_ref,
              paid_at,
              status,
              reconciled_at,
              statement_id
         FROM payments
        WHERE transaction_ref = ANY($1::text[])
          AND status <> 'REVERSED'`,
      [refs],
    )
    for (const row of found.rows) {
      paymentsByRef.set(row.transaction_ref.toUpperCase(), row)
    }
  }

  const differences: ReconciliationDifferenceDto[] = []
  const matchedRefs = new Set<string>()
  let matched = 0
  const now = input.clock.now()

  for (const row of input.rows) {
    const payment = paymentsByRef.get(row.transactionRef)
    if (!payment) {
      differences.push(
        differenceDto({
          side: 'STATEMENT_ONLY',
          transactionRef: row.transactionRef,
          amountKes: row.amountKes,
          paidAt: row.paidAt,
          method: 'PAYBILL',
          paymentId: null,
        }),
      )
      continue
    }

    // INV-13: CASH / BANK / TILL on a colliding TransID must never reconcile
    // against a Paybill statement — surface as statement-only.
    if (isExcludedMethod(payment.method) || !isReconcilableMethod(payment.method)) {
      differences.push(
        differenceDto({
          side: 'STATEMENT_ONLY',
          transactionRef: row.transactionRef,
          amountKes: row.amountKes,
          paidAt: row.paidAt,
          method: 'PAYBILL',
          paymentId: null,
        }),
      )
      continue
    }

    const paymentAmount = toWholeShillings(payment.amount_kes)
    if (paymentAmount !== row.amountKes) {
      differences.push(
        differenceDto({
          side: 'AMOUNT_MISMATCH',
          transactionRef: row.transactionRef,
          amountKes: row.amountKes,
          paidAt: row.paidAt,
          method: payment.method,
          paymentId: payment.id,
        }),
      )
      continue
    }

    // Already reconciled to this statement (idempotent re-match) or stamp now.
    if (payment.statement_id !== input.statementId || payment.reconciled_at === null) {
      await client.query(
        `UPDATE payments
            SET reconciled_at = COALESCE(reconciled_at, $2::timestamptz),
                statement_id = $3,
                updated_at = now()
          WHERE id = $1
            AND method = ANY($4::text[])
            AND status <> 'REVERSED'`,
        [payment.id, now.toISOString(), input.statementId, [...RECONCILABLE_METHODS]],
      )
    }
    matched += 1
    matchedRefs.add(row.transactionRef)
  }

  // PAYMENT_ONLY: unreconciled PAYBILL/STK_PUSH within covered_through that are
  // not on this statement. Never CASH/BANK/TILL (INV-13).
  const missing = await client.query<PaymentMatchRow>(
    `SELECT id,
            amount_kes::text AS amount_kes,
            method,
            transaction_ref,
            paid_at,
            status,
            reconciled_at,
            statement_id
       FROM payments
      WHERE method = ANY($1::text[])
        AND status <> 'REVERSED'
        AND transaction_ref IS NOT NULL
        AND (paid_at AT TIME ZONE 'Africa/Nairobi')::date <= $2::date
        AND reconciled_at IS NULL
        AND NOT (transaction_ref = ANY($3::text[]))
      ORDER BY paid_at ASC, id ASC`,
    [[...RECONCILABLE_METHODS], input.coveredThrough, refs],
  )

  for (const payment of missing.rows) {
    if (!payment.transaction_ref || !isReconcilableMethod(payment.method)) continue
    if (matchedRefs.has(payment.transaction_ref.toUpperCase())) continue
    differences.push(
      differenceDto({
        side: 'PAYMENT_ONLY',
        transactionRef: payment.transaction_ref.toUpperCase(),
        amountKes: payment.amount_kes,
        paidAt: payment.paid_at,
        method: payment.method,
        paymentId: payment.id,
      }),
    )
  }

  differences.sort((a, b) => {
    const sideOrder = { STATEMENT_ONLY: 0, AMOUNT_MISMATCH: 1, PAYMENT_ONLY: 2 }
    const sideCmp = sideOrder[a.side] - sideOrder[b.side]
    if (sideCmp !== 0) return sideCmp
    return a.transaction_ref.localeCompare(b.transaction_ref)
  })

  return { matched, differences }
}

/** Run work inside BEGIN/COMMIT with ROLLBACK on error. */
export async function withReconciliationTransaction<T>(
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

/**
 * Import a Paybill CSV, match PAYBILL/STK_PUSH payments, store covered_through.
 * Idempotent on content hash: the same CSV returns the existing statement.
 * Caller owns the transaction.
 */
export async function importPaybillStatement(
  client: SqlClient,
  input: {
    csv: string
    coveredThrough: string
    actorEmail: string
    clock: Clock
  },
): Promise<StatementImportResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.coveredThrough)) {
    throw new ReconciliationError('VALIDATION_FAILED', 'covered_through must be YYYY-MM-DD')
  }

  let rows: ParsedStatementRow[]
  try {
    rows = parsePaybillStatementCsv(input.csv)
  } catch (error) {
    if (error instanceof StatementCsvError) {
      throw new ReconciliationError('VALIDATION_FAILED', error.message)
    }
    throw error
  }

  const hash = contentHash(input.csv)
  const existing = await client.query<StatementImportRow>(
    `SELECT s.id,
            s.imported_at,
            u.email AS imported_by_email,
            s.covered_through::text AS covered_through,
            s.row_count,
            s.difference_count
       FROM statement_imports s
       JOIN staff_users u ON u.id = s.imported_by
      WHERE s.content_hash = $1`,
    [hash],
  )
  if (existing.rows[0]) {
    const statement = rowToStatementDto(existing.rows[0])
    const reconciliation = await getReconciliation(client, statement.id, input.clock)
    const matched = statement.row_count -
      reconciliation.differences.filter(
        (d) => d.side === 'STATEMENT_ONLY' || d.side === 'AMOUNT_MISMATCH',
      ).length
    return {
      statement: reconciliation.statement,
      created: false,
      matched,
      differences: reconciliation.differences,
    }
  }

  const staffId = await resolveStaffId(client, input.actorEmail)
  const importedAt = input.clock.now()

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO statement_imports (
       imported_at, imported_by, covered_through, row_count, difference_count, content_hash
     ) VALUES ($1::timestamptz, $2, $3::date, $4, 0, $5)
     RETURNING id`,
    [importedAt.toISOString(), staffId, input.coveredThrough, rows.length, hash],
  )
  const statementId = inserted.rows[0]?.id
  if (!statementId) {
    throw new ReconciliationError('DATABASE_UNAVAILABLE', 'Failed to insert statement import')
  }

  for (const row of rows) {
    await client.query(
      `INSERT INTO statement_rows (
         statement_id, transaction_ref, amount_kes, paid_at, bill_ref
       ) VALUES ($1, $2, $3::numeric, $4::timestamptz, $5)`,
      [
        statementId,
        row.transactionRef,
        row.amountKes,
        row.paidAt.toISOString(),
        row.billRef,
      ],
    )
  }

  const { matched, differences } = await matchAndDiff(client, {
    statementId,
    coveredThrough: input.coveredThrough,
    rows,
    clock: input.clock,
  })

  await client.query(
    `UPDATE statement_imports
        SET difference_count = $2
      WHERE id = $1`,
    [statementId, differences.length],
  )

  const statement = await loadStatement(client, statementId)
  if (!statement) {
    throw new ReconciliationError('DATABASE_UNAVAILABLE', 'Statement missing after import')
  }

  return { statement, created: true, matched, differences }
}

/** List imported statements newest-first (covered_through + imported_at). */
export async function listStatements(
  client: SqlClient,
  input: { limit?: number; cursor?: string },
): Promise<{ items: StatementImportDto[]; next_cursor: string | null }> {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
  let cursorCovered: string | null = null
  let cursorImportedAt: string | null = null
  let cursorId: string | null = null

  if (input.cursor) {
    try {
      const parsed = JSON.parse(
        Buffer.from(input.cursor, 'base64url').toString('utf8'),
      ) as { covered_through?: string; imported_at?: string; id?: string }
      if (
        typeof parsed.covered_through === 'string' &&
        typeof parsed.imported_at === 'string' &&
        typeof parsed.id === 'string'
      ) {
        cursorCovered = parsed.covered_through
        cursorImportedAt = parsed.imported_at
        cursorId = parsed.id
      } else {
        throw new Error('bad cursor')
      }
    } catch {
      throw new ReconciliationError('VALIDATION_FAILED', 'Invalid cursor')
    }
  }

  const params: unknown[] = []
  let where = ''
  if (cursorCovered && cursorImportedAt && cursorId) {
    params.push(cursorCovered, cursorImportedAt, cursorId)
    where = `WHERE (s.covered_through, s.imported_at, s.id) < ($1::date, $2::timestamptz, $3::uuid)`
  }
  params.push(limit + 1)

  const result = await client.query<StatementImportRow>(
    `SELECT s.id,
            s.imported_at,
            u.email AS imported_by_email,
            s.covered_through::text AS covered_through,
            s.row_count,
            s.difference_count
       FROM statement_imports s
       JOIN staff_users u ON u.id = s.imported_by
       ${where}
      ORDER BY s.covered_through DESC, s.imported_at DESC, s.id DESC
      LIMIT $${params.length}`,
    params,
  )

  const hasMore = result.rows.length > limit
  const page = hasMore ? result.rows.slice(0, limit) : result.rows
  const items = page.map(rowToStatementDto)
  const last = page[page.length - 1]
  const next_cursor =
    hasMore && last
      ? Buffer.from(
          JSON.stringify({
            covered_through: formatCoveredThrough(last.covered_through),
            imported_at: formatTimestamp(last.imported_at),
            id: last.id,
          }),
          'utf8',
        ).toString('base64url')
      : null

  return { items, next_cursor }
}

/**
 * Differences for one statement. Re-runs matching so a payment that arrives
 * after import is stamped (reconciled_at / statement_id) and drops out of
 * STATEMENT_ONLY. INV-13: CASH, BANK, TILL never appear.
 * Caller owns the transaction when stamping.
 */
export async function getReconciliation(
  client: SqlClient,
  statementId: string,
  clock: Clock,
): Promise<ReconciliationDto> {
  const statement = await loadStatement(client, statementId)
  if (!statement) {
    throw new ReconciliationError('NOT_FOUND', 'Statement import not found')
  }

  const rowsResult = await client.query<{
    transaction_ref: string
    amount_kes: string
    paid_at: Date | string
  }>(
    `SELECT transaction_ref,
            amount_kes::text AS amount_kes,
            paid_at
       FROM statement_rows
      WHERE statement_id = $1
      ORDER BY paid_at ASC, transaction_ref ASC`,
    [statementId],
  )

  const rows: ParsedStatementRow[] = rowsResult.rows.map((r) => ({
    transactionRef: r.transaction_ref,
    amountKes: toWholeShillings(r.amount_kes),
    paidAt: r.paid_at instanceof Date ? r.paid_at : new Date(r.paid_at),
    billRef: null,
  }))

  const { differences } = await matchAndDiff(client, {
    statementId,
    coveredThrough: statement.covered_through,
    rows,
    clock,
  })

  if (differences.length !== statement.difference_count) {
    await client.query(
      `UPDATE statement_imports SET difference_count = $2 WHERE id = $1`,
      [statementId, differences.length],
    )
    statement.difference_count = differences.length
  }

  return {
    statement,
    clean_through: differences.length === 0 ? statement.covered_through : null,
    differences,
  }
}
