/**
 * Nightly ledger consistency check (B2.10 / INV-21, spec §4).
 *
 * Read-only. Verifies:
 * 1. Every account's derived/cached balance equals SUM(ledger_entries.amount_kes).
 * 2. No CONFIRMED payment exists without a matching PAYMENT ledger entry
 *    (REVERSED payments must not flag).
 * 3. No account has unallocated credit (> 0) while also having an unpaid
 *    (UNPAID or PARTIAL) posted invoice.
 */

import type { Clock } from '../../clock'
import { accountBalance } from '../ledger/balance'
import { formatLedgerMoney, parseLedgerMoney } from '../ledger/money'
import type { SqlClient } from '../ledger/types'
import {
  alertLedgerConsistency,
  type AlertDispatcher,
} from '../notifications/alerts'

export type ConsistencyViolation =
  | {
      kind: 'balance_mismatch'
      accountId: string
      accountNumber: string
      derivedBalance: string
      ledgerSum: string
    }
  | {
      kind: 'confirmed_payment_without_ledger'
      paymentId: string
      transactionRef: string | null
      accountId: string | null
    }
  | {
      kind: 'unallocated_credit_with_unpaid_invoice'
      accountId: string
      accountNumber: string
    }

export type LedgerConsistencyResult = {
  ok: boolean
  checkedAt: string
  violations: ConsistencyViolation[]
}

export type LedgerConsistencyDeps = {
  clock: Clock
  alerts?: AlertDispatcher
  /**
   * Optional derived/cached balance reader (spec §4: "a cached copy may exist").
   * When provided, its value is compared to SUM(ledger). When omitted, the
   * module recomputes via `accountBalance` (the canonical derived balance).
   * Tests inject a drifted cache to seed the balance_mismatch fault.
   */
  getCachedBalance?: (accountId: string, ledgerSum: string) => Promise<string>
}

function normalizeMoney(value: string): string {
  const raw = value.includes('.') ? value : `${value}.00`
  return formatLedgerMoney(parseLedgerMoney(raw, 'balance', { allowZero: true }))
}

function moneyEqual(a: string, b: string): boolean {
  return normalizeMoney(a) === normalizeMoney(b)
}

/**
 * INV-21 read-only consistency scan. Fires an operational alert when
 * `violations.length > 0`. Never mutates the ledger.
 */
export async function checkLedgerConsistency(
  client: SqlClient,
  deps: LedgerConsistencyDeps,
): Promise<LedgerConsistencyResult> {
  const checkedAt = deps.clock.now().toISOString()
  const violations: ConsistencyViolation[] = []

  // --- (1) balance = SUM(ledger) ---
  const accounts = await client.query<{ id: string; account_number: string; ledger_sum: string }>(
    `SELECT a.id,
            a.account_number,
            coalesce((
              SELECT sum(le.amount_kes) FROM ledger_entries le WHERE le.account_id = a.id
            ), 0)::text AS ledger_sum
       FROM accounts a
      ORDER BY a.account_number`,
  )

  for (const row of accounts.rows) {
    const ledgerSum = normalizeMoney(row.ledger_sum)
    const derived = deps.getCachedBalance
      ? normalizeMoney(await deps.getCachedBalance(row.id, ledgerSum))
      : normalizeMoney(await accountBalance(client, row.id))
    if (!moneyEqual(derived, ledgerSum)) {
      violations.push({
        kind: 'balance_mismatch',
        accountId: row.id,
        accountNumber: row.account_number,
        derivedBalance: derived,
        ledgerSum,
      })
    }
  }

  // --- (2) CONFIRMED payment without PAYMENT ledger entry ---
  // REVERSED payments are excluded by status filter (must not flag).
  const orphanPayments = await client.query<{
    id: string
    transaction_ref: string | null
    account_id: string | null
  }>(
    `SELECT p.id, p.transaction_ref, p.account_id
       FROM payments p
      WHERE p.status = 'CONFIRMED'
        AND NOT EXISTS (
          SELECT 1 FROM ledger_entries le
           WHERE le.entry_type = 'PAYMENT'
             AND le.reference_type = 'PAYMENT'
             AND le.reference_id = p.id
        )
      ORDER BY p.created_at ASC`,
  )
  for (const row of orphanPayments.rows) {
    violations.push({
      kind: 'confirmed_payment_without_ledger',
      paymentId: row.id,
      transactionRef: row.transaction_ref,
      accountId: row.account_id,
    })
  }

  // --- (3) unallocated credit while a posted invoice is UNPAID/PARTIAL ---
  const creditWithUnpaid = await client.query<{ id: string; account_number: string }>(
    `WITH entry_net AS (
       SELECT e.id, e.account_id, e.entry_type, e.amount_kes, e.reference_type, e.reference_id, e.posted_at,
              coalesce((
                SELECT sum(a.amount_kes) FROM allocations a WHERE a.credit_entry_id = e.id
              ), 0) AS credit_net,
              coalesce((
                SELECT sum(a.amount_kes) FROM allocations a WHERE a.debit_entry_id = e.id
              ), 0) AS debit_net
         FROM ledger_entries e
     ),
     zeroed_payment AS (
       SELECT e.id
         FROM entry_net e
         JOIN payment_corrections pc
           ON pc.from_account_id = e.account_id
          AND pc.created_at >= e.posted_at
          AND (
            (e.reference_type = 'PAYMENT' AND pc.payment_id = e.reference_id)
            OR (
              e.reference_type = 'PAYMENT_CORRECTION'
              AND pc.payment_id = (
                SELECT pc2.payment_id FROM payment_corrections pc2 WHERE pc2.id = e.reference_id
              )
            )
          )
        WHERE e.entry_type = 'PAYMENT'
     ),
     available AS (
       SELECT account_id,
              sum(CASE
                WHEN amount_kes < 0
                 AND entry_type IN ('PAYMENT', 'CREDIT_NOTE', 'OPENING_BALANCE')
                 AND id NOT IN (SELECT id FROM zeroed_payment)
                  THEN greatest((-amount_kes) - credit_net, 0)
                ELSE 0
              END) AS credit_left
         FROM entry_net
        GROUP BY account_id
     ),
     unpaid_invoices AS (
       SELECT e.account_id
         FROM entry_net e
         JOIN invoices i
           ON i.id = e.reference_id
          AND e.entry_type = 'INVOICE'
          AND e.reference_type = 'INVOICE'
          AND i.status = 'POSTED'
        WHERE e.amount_kes > 0
          AND greatest(e.amount_kes - e.debit_net, 0) > 0
        GROUP BY e.account_id
     )
     SELECT a.id, a.account_number
       FROM accounts a
       JOIN available av ON av.account_id = a.id AND av.credit_left > 0
       JOIN unpaid_invoices ui ON ui.account_id = a.id
      ORDER BY a.account_number`,
  )
  for (const row of creditWithUnpaid.rows) {
    violations.push({
      kind: 'unallocated_credit_with_unpaid_invoice',
      accountId: row.id,
      accountNumber: row.account_number,
    })
  }

  const result: LedgerConsistencyResult = {
    ok: violations.length === 0,
    checkedAt,
    violations,
  }

  if (violations.length > 0) {
    const counts = {
      balance_mismatch: 0,
      confirmed_payment_without_ledger: 0,
      unallocated_credit_with_unpaid_invoice: 0,
    }
    for (const v of violations) counts[v.kind] += 1
    alertLedgerConsistency(deps.alerts, {
      checkedAt,
      violationCount: violations.length,
      summary: `balance_mismatch=${counts.balance_mismatch}; confirmed_without_ledger=${counts.confirmed_payment_without_ledger}; unallocated_with_unpaid_invoice=${counts.unallocated_credit_with_unpaid_invoice}`,
    })
  }

  return result
}
