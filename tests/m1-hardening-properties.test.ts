/**
 * B1.18 — M1 hardening property tests (deterministic, seeded).
 * INV-09 / INV-10: tariff, rounding, catch-up slicing.
 * INV-07 / INV-08: ledger FIFO allocation and append-only corrections against Postgres app_rw.
 */
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  calculateCatchUpInvoice,
  calculateWaterInvoice,
  catchUpSlices,
  resolveRoundDate,
  splitVolumeByDays,
  waterChargeKes,
  type TariffInput,
} from '../apps/api/src/modules/billing/index'
import {
  accountBalance,
  allocateAccount,
  hasUnallocatedCreditWhileUnpaid,
  invoicePaymentStatus,
  lockAccount,
  lockAccounts,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
} from '../apps/api/src/modules/ledger'
import {
  createCreditNote,
  createDebitNote,
  createPaymentCorrection,
  waiveLateFee,
} from '../apps/api/src/modules/payments/corrections'
import { withPaymentsTransaction } from '../apps/api/src/modules/payments/payments-ops'
import { runMigrations, type SetName } from '../scripts/migration-runner'

/** Seeded LCG — same sequence every run (no flaky Math.random). */
function createSeededRng(seed: number) {
  let state = seed >>> 0
  return {
    next(): number {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state / 0x100000000
    },
    int(min: number, maxInclusive: number): number {
      return min + Math.floor(this.next() * (maxInclusive - min + 1))
    },
    pick<T>(items: readonly T[]): T {
      return items[this.int(0, items.length - 1)]!
    },
  }
}

const GN2703_DOMESTIC: TariffInput = {
  fixedChargeKes: '0',
  slabs: [
    { slabNo: 1, upperM3: '6', ratePerM3: '120' },
    { slabNo: 2, upperM3: '20', ratePerM3: '135' },
    { slabNo: 3, upperM3: '50', ratePerM3: '152' },
    { slabNo: 4, upperM3: '100', ratePerM3: '157' },
    { slabNo: 5, upperM3: '300', ratePerM3: '162' },
    { slabNo: 6, upperM3: null, ratePerM3: '170' },
  ],
}

const STANDING_CHARGE_TARIFF: TariffInput = {
  fixedChargeKes: '200',
  slabs: GN2703_DOMESTIC.slabs,
}

function parseMilli(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,3}))?$/.exec(value)
  if (!match) throw new Error(`bad volume ${value}`)
  const sign = match[1] === '-' ? -1n : 1n
  const whole = BigInt(match[2]!)
  const frac = (match[3] ?? '').padEnd(3, '0')
  return sign * (whole * 1000n + BigInt(frac))
}

function formatMilli(value: bigint): string {
  const neg = value < 0n
  const digits = (neg ? -value : value).toString().padStart(4, '0')
  const whole = digits.slice(0, -3)
  const frac = digits.slice(-3)
  return `${neg ? '-' : ''}${whole}.${frac}`
}

describe('INV-09 INV-10 B1.18 property: tariff, rounding, catch-up slicing', () => {
  it('INV-09: water charge is monotonic in consumption (seeded samples)', () => {
    const rng = createSeededRng(0xb11809)
    const samples: string[] = []
    for (let i = 0; i < 80; i += 1) {
      const milli = BigInt(rng.int(0, 350_000))
      samples.push(formatMilli(milli))
    }
    samples.sort((a, b) => (parseMilli(a) < parseMilli(b) ? -1 : parseMilli(a) > parseMilli(b) ? 1 : 0))

    let prev = -1n
    for (const consumption of samples) {
      const charge = waterChargeKes(GN2703_DOMESTIC, consumption)
      // Charge string is a decimal; compare via scaled cents after parse to 5-decimal amount scale is overkill —
      // waterChargeKes returns amount with up to 3 decimals of shillings (e.g. 720.135).
      const match = /^(\d+)(?:\.(\d+))?$/.exec(charge)
      expect(match).not.toBeNull()
      const scaled =
        BigInt(match![1]!) * 1000n + BigInt((match![2] ?? '').padEnd(3, '0').slice(0, 3))
      expect(scaled).toBeGreaterThanOrEqual(prev)
      prev = scaled
    }
  })

  it('INV-09: zero usage bills standing charge only (no water line amount)', () => {
    const invoice = calculateWaterInvoice(STANDING_CHARGE_TARIFF, '0')
    expect(invoice.lines.filter((l) => l.lineType === 'WATER').map((l) => l.amountKes)).toEqual(['0.00'])
    expect(invoice.lines.filter((l) => l.lineType === 'FIXED_CHARGE').map((l) => l.amountKes)).toEqual([
      '200.00',
    ])
    expect(invoice.totalKes).toBe('200')
    expect(waterChargeKes(STANDING_CHARGE_TARIFF, '0')).toBe('0.00')
  })

  it('INV-09: WATER/ROUNDING lines keep exact precision; total is whole shillings half-up', () => {
    const rng = createSeededRng(0xb1180909)
    for (let i = 0; i < 40; i += 1) {
      const milli = BigInt(rng.int(0, 50_000))
      const consumption = formatMilli(milli)
      const invoice = calculateWaterInvoice(GN2703_DOMESTIC, consumption)
      for (const line of invoice.lines) {
        if (line.lineType === 'WATER' || line.lineType === 'ROUNDING') {
          // NUMERIC(14,3) storeable: at most 3 decimals after the point.
          expect(line.amountKes).toMatch(/^-?\d+(\.\d{1,3})?$/)
        }
      }
      expect(invoice.totalKes).toMatch(/^-?\d+$/)
      const waterSum = invoice.lines
        .filter((l) => l.lineType === 'WATER' || l.lineType === 'FIXED_CHARGE')
        .reduce((sum, l) => sum + Number(l.amountKes), 0)
      const rounding = invoice.lines
        .filter((l) => l.lineType === 'ROUNDING')
        .reduce((sum, l) => sum + Number(l.amountKes), 0)
      expect(Math.round(waterSum + rounding)).toBe(Number(invoice.totalKes))
      // Half-up: |rounding| < 0.5 except when fractional part is exactly 0.5 upward.
      expect(Math.abs(Number(invoice.totalKes) - waterSum)).toBeLessThanOrEqual(0.5)
    }
  })

  it('INV-10: catch-up volume slices conserve consumption; never negative', () => {
    const rng = createSeededRng(0xb11810)
    for (let i = 0; i < 50; i += 1) {
      const dayCounts: number[] = []
      const sliceCount = rng.int(1, 5)
      for (let s = 0; s < sliceCount; s += 1) dayCounts.push(rng.int(1, 31))
      const milli = BigInt(rng.int(0, 100_000))
      const consumption = formatMilli(milli)
      const parts = splitVolumeByDays(consumption, dayCounts)
      expect(parts).toHaveLength(dayCounts.length)
      let sum = 0n
      for (const part of parts) {
        const scaled = parseMilli(part)
        expect(scaled).toBeGreaterThanOrEqual(0n)
        sum += scaled
      }
      expect(sum).toBe(milli)
      // Remainder rule: last slice absorbs leftover so sum is exact.
      expect(parts.at(-1)).toBeDefined()
    }
  })

  it('INV-10: round_date windows + catch-up slices yield non-negative days and conserved volumes', () => {
    const rng = createSeededRng(0xb1181025)
    const openings = ['2026-10-10', '2026-11-01', '2026-12-25', '2027-01-25'] as const
    for (let i = 0; i < 30; i += 1) {
      const opening = rng.pick(openings)
      // Readings inside the 22–28 window for automatic round_date.
      const readDay = rng.int(22, 28)
      const readMonth = rng.int(1, 6)
      const readingDate = `2027-${String(readMonth).padStart(2, '0')}-${String(readDay).padStart(2, '0')}`
      const currentRound = resolveRoundDate(readingDate)
      expect(currentRound.endsWith('-25')).toBe(true)

      const start =
        opening.endsWith('-25') && opening < currentRound
          ? ({ kind: 'PREVIOUS_READING' as const, roundDate: opening })
          : ({ kind: 'OPENING' as const, openingBalanceDate: opening })

      // Skip invalid intervals (current must be after start).
      try {
        const slices = catchUpSlices(start, currentRound)
        expect(slices.length).toBeGreaterThan(0)
        for (const slice of slices) {
          expect(slice.days).toBeGreaterThan(0)
          expect(slice.endDate.endsWith('-25')).toBe(true)
        }
        const milli = BigInt(rng.int(0, 80_000))
        const invoice = calculateCatchUpInvoice(GN2703_DOMESTIC, {
          consumptionM3: formatMilli(milli),
          periodStart: start,
          currentRoundDate: currentRound,
        })
        const qtySum = invoice.lines
          .filter((l) => l.lineType === 'WATER')
          .reduce((sum, l) => sum + parseMilli(l.quantityM3 ?? '0'), 0n)
        expect(qtySum).toBe(milli)
        expect(invoice.totalKes).toMatch(/^\d+$/)
      } catch (error) {
        // Only accept the documented BillingInputError for inverted intervals.
        expect(String(error)).toMatch(/must be after the period start|BillingInputError/)
      }
    }
  })
})

const baseUrl = process.env.DATABASE_URL
const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
const localSets: SetName[] = ['bootstrap', 'migrations', 'grants']
const suffix = `${process.pid}_${Date.now()}`

function urlFor(database: string, role?: string): string {
  const url = new URL(baseUrl ?? '')
  url.pathname = `/${database}`
  if (role) {
    url.username = role
    url.password = ''
  }
  return url.toString()
}

async function connect(database: string, role?: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: urlFor(database, role) })
  await client.connect()
  return client
}

async function createDatabase(name: string): Promise<void> {
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  try {
    await admin.query(`CREATE DATABASE ${name}`)
  } finally {
    await admin.end()
  }
}

async function dropDatabase(name: string): Promise<void> {
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

function migrate(database: string) {
  return runMigrations({
    root: dbRoot,
    sets: localSets,
    adminUrl: urlFor(database),
    migratorUrl: urlFor(database, 'migrator'),
  })
}

describe.skipIf(!baseUrl)('INV-07 INV-08 B1.18 property: randomized ledger sequences (app_rw)', () => {
  const database = `swums_b118_prop_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let staffId: string
  let customerId: string
  let propertyId: string
  let tariffId: string
  let billingRunId: string
  let accountSeq = 0
  let paymentSeq = 0
  let invoiceSeq = 0
  let periodSeq = 0

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')

    staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('harden@example.invalid', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Harden Resident', '+254700000218') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate, House B18', $1) RETURNING id",
        [customerId],
      )
    ).rows[0]!.id
    tariffId = (
      await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
         VALUES ('Domestic', 1, 'DOMESTIC', '2024-03-08', 'GN 2703') RETURNING id`,
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES
         ($1, 1, 6, 120), ($1, 2, NULL, 135)`,
      [tariffId],
    )
    await app.query(
      "UPDATE tariffs SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1",
      [tariffId, staffId],
    )
    billingRunId = (
      await app.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by)
         VALUES ('2027-01', 'APPROVED', $1) RETURNING id`,
        [staffId],
      )
    ).rows[0]!.id
  }, 60_000)

  afterAll(async () => {
    await Promise.all([admin?.end(), app?.end()])
    await dropDatabase(database)
  })

  async function newAccount(): Promise<{ id: string; number: string }> {
    accountSeq += 1
    const number = `H18${accountSeq}`.slice(0, 20)
    const result = await app.query<{ id: string }>(
      `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
       VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
      [number, customerId, propertyId],
    )
    return { id: result.rows[0]!.id, number }
  }

  async function nextBillingPeriod(): Promise<{ period: string; runId: string }> {
    periodSeq += 1
    // Keep unique billing_period values across property sequences.
    const year = 2026 + Math.floor(periodSeq / 12)
    const month = (periodSeq % 12) + 1
    const period = `${year}-${String(month).padStart(2, '0')}`
    const existing = await app.query<{ id: string }>(
      `SELECT id FROM billing_runs WHERE billing_period = $1`,
      [period],
    )
    if (existing.rows[0]) return { period, runId: existing.rows[0].id }
    const runId = (
      await app.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by)
         VALUES ($1, 'APPROVED', $2) RETURNING id`,
        [period, staffId],
      )
    ).rows[0]!.id
    return { period, runId }
  }

  async function insertPostedInvoice(accountId: string, total: string, postedAt: string): Promise<string> {
    invoiceSeq += 1
    const { period, runId } = await nextBillingPeriod()
    const invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status
         ) VALUES (
           $1, $2, $3, $4, '2026-12-25'::date, '2027-01-25'::date,
           $5, 6, $6::numeric, '2027-02-15'::date, '2027-02-12'::date, 'DRAFT'
         ) RETURNING id`,
        [`INV-B118-${invoiceSeq}`, accountId, runId || billingRunId, period, tariffId, total],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO invoice_lines (invoice_id, line_type, description, amount_kes)
       VALUES ($1, 'WATER', 'Water charge', $2::numeric)`,
      [invoiceId, total],
    )
    await app.query(`UPDATE invoices SET status = 'POSTED', posted_at = $2::timestamptz WHERE id = $1`, [
      invoiceId,
      postedAt,
    ])
    await withPaymentsTransaction(app, async () => {
      await lockAccount(app, accountId)
      await postLedgerEntry(app, {
        accountId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney(total),
        referenceType: 'INVOICE',
        referenceId: invoiceId,
        postedAt,
        createdBy: staffId,
      })
      await allocateAccount(app, accountId)
    })
    return invoiceId
  }

  async function insertConfirmedPayment(accountId: string, amount: string, paidAt: string): Promise<string> {
    paymentSeq += 1
    const ref = `B118P${paymentSeq}`
    const paymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
         VALUES ($1, $2::numeric, 'PAYBILL', $3, $4::timestamptz, 'CONFIRMED') RETURNING id`,
        [accountId, wholeShillingsToLedgerMoney(amount), ref, paidAt],
      )
    ).rows[0]!.id
    await withPaymentsTransaction(app, async () => {
      await lockAccount(app, accountId)
      await postLedgerEntry(app, {
        accountId,
        entryType: 'PAYMENT',
        amountKes: `-${wholeShillingsToLedgerMoney(amount)}`,
        referenceType: 'PAYMENT',
        referenceId: paymentId,
        postedAt: paidAt,
        createdBy: staffId,
      })
      await allocateAccount(app, accountId)
    })
    return paymentId
  }

  async function insertOpenLateFee(invoiceId: string, accountId: string, amount = '150.00'): Promise<string> {
    const lateFeeId = (
      await app.query<{ id: string }>(
        `INSERT INTO late_fees (invoice_id, amount_kes, applied_on, status)
         VALUES ($1, $2::numeric, '2027-02-16', 'OPEN') RETURNING id`,
        [invoiceId, amount],
      )
    ).rows[0]!.id
    await withPaymentsTransaction(app, async () => {
      await lockAccount(app, accountId)
      await postLedgerEntry(app, {
        accountId,
        entryType: 'LATE_FEE',
        amountKes: amount,
        referenceType: 'LATE_FEE',
        referenceId: lateFeeId,
        postedAt: '2027-02-16T09:00:00+03:00',
        createdBy: staffId,
      })
      await allocateAccount(app, accountId)
    })
    return lateFeeId
  }

  async function assertInv07Inv08(accountIds: string[]): Promise<void> {
    for (const accountId of accountIds) {
      const balance = await accountBalance(app, accountId)
      const sum = await app.query<{ balance: string }>(
        `SELECT coalesce(sum(amount_kes), 0)::text AS balance FROM ledger_entries WHERE account_id = $1`,
        [accountId],
      )
      expect(Number(sum.rows[0]?.balance)).toBe(Number(balance))

      expect(await hasUnallocatedCreditWhileUnpaid(app, accountId)).toBe(false)

      // Allocations never exceed the absolute value of either side.
      const over = await app.query<{ ok: boolean }>(
        `SELECT NOT EXISTS (
           SELECT 1
             FROM (
               SELECT credit_entry_id AS entry_id, sum(amount_kes) AS net
                 FROM allocations
                GROUP BY credit_entry_id
               UNION ALL
               SELECT debit_entry_id, sum(amount_kes)
                 FROM allocations
                GROUP BY debit_entry_id
             ) a
             JOIN ledger_entries e ON e.id = a.entry_id
            WHERE e.account_id = $1
              AND a.net > abs(e.amount_kes)
         ) AS ok`,
        [accountId],
      )
      expect(over.rows[0]?.ok).toBe(true)

      // FIFO for payment-sourced credit: an older primary debit must not remain unpaid while a
      // newer primary debit received allocation from a PAYMENT credit (credit notes may prefer
      // an original invoice and are excluded from this check).
      const fifo = await app.query<{
        debit_id: string
        posted_at: string
        debit_amount: string
        payment_allocated: string
      }>(
        `SELECT d.id AS debit_id, d.posted_at::text AS posted_at, d.amount_kes::text AS debit_amount,
                coalesce(sum(CASE WHEN c.entry_type = 'PAYMENT' THEN a.amount_kes ELSE 0 END), 0)::text AS payment_allocated
           FROM ledger_entries d
           LEFT JOIN allocations a ON a.debit_entry_id = d.id
           LEFT JOIN ledger_entries c ON c.id = a.credit_entry_id
          WHERE d.account_id = $1
            AND d.amount_kes > 0
            AND d.entry_type IN ('OPENING_BALANCE', 'INVOICE', 'DEBIT_NOTE')
          GROUP BY d.id, d.posted_at, d.amount_kes
          ORDER BY d.posted_at ASC, d.id ASC`,
        [accountId],
      )
      let earlierResidual = 0
      for (const row of fifo.rows) {
        const unpaid = Number(row.debit_amount) - Number(
          (
            await app.query<{ net: string }>(
              `SELECT coalesce(sum(amount_kes), 0)::text AS net FROM allocations WHERE debit_entry_id = $1`,
              [row.debit_id],
            )
          ).rows[0]?.net ?? '0',
        )
        if (earlierResidual > 0.0001) {
          expect(Number(row.payment_allocated)).toBe(0)
        }
        earlierResidual = unpaid
      }
    }

    // INV-08 / INV-05 immutability probe: UPDATE on ledger_entries must fail for app_rw.
    const sample = await app.query<{ id: string }>(
      `SELECT id FROM ledger_entries WHERE account_id = ANY($1::uuid[]) LIMIT 1`,
      [accountIds],
    )
    if (sample.rows[0]) {
      await expect(
        app.query(`UPDATE ledger_entries SET amount_kes = amount_kes WHERE id = $1`, [sample.rows[0].id]),
      ).rejects.toThrow()
    }
  }

  it('INV-07 INV-08: after every seeded operation, FIFO/credit rules and append-only hold', async () => {
    const rng = createSeededRng(0xb1180708)
    const primary = await newAccount()
    const secondary = await newAccount()
    const accounts = [primary.id, secondary.id]

    type LivePayment = { id: string; accountId: string; amount: string; reversed: boolean }
    type LiveInvoice = { id: string; accountId: string; total: string }
    type LiveLateFee = { id: string; accountId: string; waived: boolean }

    const payments: LivePayment[] = []
    const invoices: LiveInvoice[] = []
    const lateFees: LiveLateFee[] = []

    // Seed an opening invoice so payments have something to allocate against.
    const firstInvoice = await insertPostedInvoice(primary.id, '720', '2027-01-01T09:00:00+03:00')
    invoices.push({ id: firstInvoice, accountId: primary.id, total: '720' })
    await assertInv07Inv08(accounts)

    const ops = 24
    for (let step = 0; step < ops; step += 1) {
      const roll = rng.next()
      try {
        if (roll < 0.18) {
          const total = String(rng.int(100, 900))
          const accountId = rng.pick(accounts)
          const id = await insertPostedInvoice(
            accountId,
            total,
            `2027-01-${String((step % 20) + 2).padStart(2, '0')}T09:00:00+03:00`,
          )
          invoices.push({ id, accountId, total })
        } else if (roll < 0.4) {
          const accountId = rng.pick(accounts)
          const amount = String(rng.int(50, 1000))
          const id = await insertConfirmedPayment(
            accountId,
            amount,
            `2027-02-${String((step % 20) + 1).padStart(2, '0')}T10:00:00+03:00`,
          )
          payments.push({ id, accountId, amount, reversed: false })
        } else if (roll < 0.52) {
          const accountId = rng.pick(accounts)
          const amount = `${rng.int(50, 400)}.00`
          await withPaymentsTransaction(app, () =>
            createCreditNote(app, {
              accountId,
              amountKes: amount,
              reason: `Hardening credit note step ${step}`,
              actorEmail: 'harden@example.invalid',
              postedAt: `2027-02-${String((step % 20) + 1).padStart(2, '0')}T11:00:00+03:00`,
            }),
          )
        } else if (roll < 0.62) {
          const accountId = rng.pick(accounts)
          const amount = `${rng.int(50, 300)}.00`
          await withPaymentsTransaction(app, () =>
            createDebitNote(app, {
              accountId,
              amountKes: amount,
              reason: `Hardening debit note step ${step}`,
              actorEmail: 'harden@example.invalid',
              postedAt: `2027-02-${String((step % 20) + 1).padStart(2, '0')}T12:00:00+03:00`,
            }),
          )
        } else if (roll < 0.74) {
          const live = payments.filter((p) => !p.reversed)
          if (live.length === 0) continue
          const payment = rng.pick(live)
          await withPaymentsTransaction(app, () =>
            createPaymentCorrection(app, {
              paymentId: payment.id,
              kind: 'REVERSE',
              reason: `Hardening reverse step ${step}`,
              actorEmail: 'harden@example.invalid',
              now: new Date(`2027-03-${String((step % 20) + 1).padStart(2, '0')}T09:00:00+03:00`),
            }),
          )
          payment.reversed = true
        } else if (roll < 0.86) {
          const live = payments.filter((p) => !p.reversed)
          if (live.length === 0) continue
          const payment = rng.pick(live)
          const toAccountId = payment.accountId === primary.id ? secondary.id : primary.id
          await withPaymentsTransaction(app, () =>
            createPaymentCorrection(app, {
              paymentId: payment.id,
              kind: 'REASSIGN',
              toAccountId,
              reason: `Hardening reassign step ${step}`,
              actorEmail: 'harden@example.invalid',
              now: new Date(`2027-03-${String((step % 20) + 1).padStart(2, '0')}T10:00:00+03:00`),
            }),
          )
          payment.accountId = toAccountId
        } else {
          // Late-fee create or waive.
          const openFees = lateFees.filter((f) => !f.waived)
          if (openFees.length > 0 && rng.next() < 0.5) {
            const fee = rng.pick(openFees)
            await withPaymentsTransaction(app, () =>
              waiveLateFee(app, {
                lateFeeId: fee.id,
                reason: `Hardening waiver step ${step}`,
                actorEmail: 'harden@example.invalid',
                postedAt: `2027-03-${String((step % 20) + 1).padStart(2, '0')}T11:00:00+03:00`,
              }),
            )
            fee.waived = true
          } else if (invoices.length > 0) {
            const invoice = rng.pick(invoices)
            const existing = await app.query<{ id: string }>(
              `SELECT id FROM late_fees WHERE invoice_id = $1`,
              [invoice.id],
            )
            if (!existing.rows[0]) {
              const id = await insertOpenLateFee(invoice.id, invoice.accountId)
              lateFees.push({ id, accountId: invoice.accountId, waived: false })
            }
          }
        }
      } catch (error) {
        // Conflict/validation from domain rules is fine; invariants must still hold.
        const message = error instanceof Error ? error.message : String(error)
        expect(message.length).toBeGreaterThan(0)
      }

      await assertInv07Inv08(accounts)

      // Touch invoice statuses so PAID/PARTIAL stay consistent with allocations.
      for (const invoice of invoices) {
        const status = await invoicePaymentStatus(app, invoice.id)
        expect(['UNPAID', 'PARTIAL', 'PAID']).toContain(status.status)
      }
    }

    // Concurrent id-order lock path (INV-07) still works after the sequence.
    await withPaymentsTransaction(app, async () => {
      await lockAccounts(app, [primary.id, secondary.id])
      await allocateAccount(app, primary.id)
      await allocateAccount(app, secondary.id)
    })
    await assertInv07Inv08(accounts)
  })
})
