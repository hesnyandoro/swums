/**
 * B3.02 — Five report endpoints + plain CSV (spec §2.2, §7.2 delivery proof).
 * Runs against real Postgres as app_rw when DATABASE_URL is set.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import { AsOfClock } from '../apps/api/src/clock'
import {
  allocateAccount,
  lockAccount,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
} from '../apps/api/src/modules/ledger'
import { asSqlClient } from '../apps/api/src/modules/payments/db'
import {
  escapeCsvField,
  reportToCsv,
  runReport,
  toCsv,
} from '../apps/api/src/modules/reports'
import { maskPhone } from '../apps/api/src/modules/reports/types'
import { runMigrations, type SetName } from '../scripts/migration-runner'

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

function hyperdriveFor(database: string): Hyperdrive {
  return { connectionString: urlFor(database, 'app_rw') } as unknown as Hyperdrive
}

function throwingR2(): R2Bucket {
  return new Proxy({} as R2Bucket, {
    get() {
      throw new Error('R2 must not be required for B3.02 reports')
    },
  })
}

function testEnv(database: string, asOf = '2027-01-16T12:00:00+03:00'): Env {
  return {
    HYPERDRIVE: hyperdriveFor(database),
    HYPERDRIVE_CACHED: hyperdriveFor(database),
    OBJECTS: throwingR2(),
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Env['ASSETS'],
    MPESA_INBOX: { send: vi.fn() } as unknown as Env['MPESA_INBOX'],
    SMS_OUTBOX: { send: vi.fn() } as unknown as Env['SMS_OUTBOX'],
    PDF_OUTBOX: { send: vi.fn() } as unknown as Env['PDF_OUTBOX'],
    ENVIRONMENT: 'test',
    RESIDENT_SIGNIN_ENABLED: 'false',
    AS_OF_CLOCK_ENABLED: 'true',
    ALLOW_AS_OF_CLOCK: 'true',
    AS_OF: asOf,
    CUSTOMER_AUTH_ADAPTER: 'fake',
    PAYMENTS_MODE: 'mock',
    SMS_MODE: 'mock',
    CF_ACCESS_TEAM_DOMAIN: 'placeholder.cloudflareaccess.com',
    CF_ACCESS_AUD: '0000000000000000000000000000000b',
    REAL_RESIDENT_DATA: 'false',
    DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
    DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
  }
}

describe('B3.02 CSV helpers (no database)', () => {
  it('neutralizes formula injection and quotes RFC 4180 specials', () => {
    expect(escapeCsvField('=1+1')).toBe("'=1+1")
    expect(escapeCsvField('+254700000001')).toBe("'+254700000001")
    expect(escapeCsvField('-12')).toBe("'-12")
    expect(escapeCsvField('@cmd')).toBe("'@cmd")
    expect(escapeCsvField('A, "B"')).toBe('"A, ""B"""')
    expect(toCsv(['A', 'B'], [['H12', '=SUM(1)']])).toBe("A,B\r\nH12,'=SUM(1)")
    expect(
      reportToCsv(
        [
          { key: 'name', label: 'Name' },
          { key: 'amt', label: 'Amount' },
        ],
        [{ name: '=SUM(1)', amt: '720' }],
      ),
    ).toBe("Name,Amount\r\n'=SUM(1),720")
  })

  it('masks payer phones for admin display', () => {
    expect(maskPhone('+254700000001')).toBe('+2547****0001')
    expect(maskPhone(null)).toBeNull()
  })
})

describe.skipIf(!baseUrl)('B3.02 reports + CSV (Postgres app_rw)', () => {
  const database = `swums_b302_reports_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let sql: ReturnType<typeof asSqlClient>
  let staffId: string
  let clerkId: string
  let readerId: string
  let customerId: string
  let propertyId: string
  let tariffId: string
  let billingRunId: string
  let meterId: string
  let accountSeq = 0

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')
    sql = asSqlClient(app)

    staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('admin@example.com', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    clerkId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('clerk@example.com', 'BILLING_CLERK') RETURNING id",
      )
    ).rows[0]!.id
    readerId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('reader@example.com', 'READER') RETURNING id",
      )
    ).rows[0]!.id

    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('=SUM(1) Synthetic', '+254700000302') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate B302', $1) RETURNING id",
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
         VALUES ('2026-12', 'APPROVED', $1) RETURNING id`,
        [staffId],
      )
    ).rows[0]!.id

    meterId = (
      await app.query<{ id: string }>(
        `INSERT INTO meters (serial_number, dial_digits, initial_reading_m3, property_id, status)
         VALUES ('M-B302-001', 6, 100.000, $1, 'INSTALLED') RETURNING id`,
        [propertyId],
      )
    ).rows[0]!.id
  }, 120_000)

  afterAll(async () => {
    await Promise.all([admin?.end(), app?.end()])
    await dropDatabase(database)
  })

  async function newAccount(label?: string): Promise<{ id: string; number: string }> {
    accountSeq += 1
    const number = (label ?? `R${accountSeq}`).slice(0, 20)
    const result = await app.query<{ id: string }>(
      `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
       VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
      [number, customerId, propertyId],
    )
    // Readings attach via meter_id on the reading row; assignment is optional for reports.
    return { id: result.rows[0]!.id, number }
  }

  async function postInvoice(opts: {
    accountId: string
    total: string
    label: string
    period?: string
    dueDate?: string
    proofCutoff?: string
    postedAt?: string
    noLateFee?: boolean
    prevReading?: string
    currReading?: string
    usage?: string
    exception?: string
    source?: string
  }): Promise<{ invoiceId: string; currReadingId: string | null }> {
    const period = opts.period ?? '2026-12'
    let prevId: string | null = null
    let currId: string | null = null
    if (opts.currReading !== undefined) {
      if (opts.prevReading !== undefined) {
        prevId = (
          await app.query<{ id: string }>(
            `INSERT INTO meter_readings (
               meter_id, reading_value, reading_date, round_date, status, source, exception_code, consumption_m3
             ) VALUES (
               $1, $2::numeric, '2026-11-25', '2026-11-25', 'APPROVED', 'ADMIN_ENTRY', 'NONE', NULL
             ) RETURNING id`,
            [meterId, opts.prevReading],
          )
        ).rows[0]!.id
      }
      currId = (
        await app.query<{ id: string }>(
          `INSERT INTO meter_readings (
             meter_id, reading_value, reading_date, round_date, status, source, exception_code, consumption_m3, client_reading_id
           ) VALUES (
             $1, $2::numeric, '2026-12-25', '2026-12-25', 'APPROVED', $3, $4, $5::numeric, $6
           ) RETURNING id`,
          [
            meterId,
            opts.currReading,
            opts.source ?? 'FIELD_APP',
            opts.exception ?? 'NONE',
            opts.usage ?? null,
            randomUUID(),
          ],
        )
      ).rows[0]!.id
    }

    const invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, prev_reading_id, curr_reading_id, usage_m3, total_amount_kes,
           due_date, proof_cutoff_date, status, no_late_fee
         ) VALUES (
           $1, $2, $3, $4, '2026-11-25'::date, '2026-12-25'::date,
           $5, $6, $7, $8::numeric, $9::numeric,
           $10::date, $11::date, 'DRAFT', $12
         ) RETURNING id`,
        [
          `INV-B302-${opts.label}`,
          opts.accountId,
          billingRunId,
          period,
          tariffId,
          prevId,
          currId,
          opts.usage ?? null,
          opts.total,
          opts.dueDate ?? '2027-01-15',
          opts.proofCutoff ?? '2027-01-12',
          opts.noLateFee ?? false,
        ],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO invoice_lines (invoice_id, line_type, description, amount_kes)
       VALUES ($1, 'WATER', 'Water charge', $2::numeric)`,
      [invoiceId, opts.total],
    )
    const postedAt = opts.postedAt ?? '2027-01-01T09:00:00+03:00'
    await app.query(`UPDATE invoices SET status = 'POSTED', posted_at = $2::timestamptz WHERE id = $1`, [
      invoiceId,
      postedAt,
    ])
    await app.query('BEGIN')
    try {
      await postLedgerEntry(sql, {
        accountId: opts.accountId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney(opts.total),
        referenceType: 'INVOICE',
        referenceId: invoiceId,
        postedAt,
        createdBy: staffId,
      })
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }
    return { invoiceId, currReadingId: currId }
  }

  async function confirmPayment(opts: {
    accountId: string
    amount: string
    ref: string
    method?: string
    paidAt?: string
    reversed?: boolean
  }): Promise<string> {
    const paidAt = opts.paidAt ?? '2027-01-14T10:00:00+03:00'
    const paymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (
           account_id, amount_kes, method, transaction_ref, paid_at, status
         ) VALUES ($1, $2::numeric, $3, $4, $5::timestamptz, 'CONFIRMED') RETURNING id`,
        [
          opts.accountId,
          wholeShillingsToLedgerMoney(opts.amount),
          opts.method ?? 'PAYBILL',
          opts.ref,
          paidAt,
        ],
      )
    ).rows[0]!.id
    await app.query('BEGIN')
    try {
      await lockAccount(sql, opts.accountId)
      const entry = await postLedgerEntry(sql, {
        accountId: opts.accountId,
        entryType: 'PAYMENT',
        amountKes: `-${wholeShillingsToLedgerMoney(opts.amount)}`,
        referenceType: 'PAYMENT',
        referenceId: paymentId,
        postedAt: paidAt,
        createdBy: staffId,
      })
      await allocateAccount(sql, opts.accountId)
      void entry
      if (opts.reversed) {
        await postLedgerEntry(sql, {
          accountId: opts.accountId,
          entryType: 'PAYMENT_REVERSAL',
          amountKes: wholeShillingsToLedgerMoney(opts.amount),
          referenceType: 'PAYMENT_CORRECTION',
          referenceId: randomUUID(),
          postedAt: '2027-01-15T10:00:00+03:00',
          createdBy: staffId,
        })
        await app.query(`UPDATE payments SET status = 'REVERSED' WHERE id = $1`, [paymentId])
      }
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }
    return paymentId
  }

  async function staffHttp(role: 'ADMIN' | 'BILLING_CLERK' | 'READER') {
    const emailByRole = {
      ADMIN: { email: 'admin@example.com', id: staffId },
      BILLING_CLERK: { email: 'clerk@example.com', id: clerkId },
      READER: { email: 'reader@example.com', id: readerId },
    } as const
    const identity = emailByRole[role]
    const bundle = await createTestAuthBundle()
    bundle.staffUsers.set({
      id: identity.id,
      email: identity.email,
      role,
      active: true,
    })
    const accessToken = await bundle.accessAuth.mintToken({ email: identity.email })
    const hono = createApp({ services: bundle.services })
    return {
      get: (path: string) =>
        hono.request(
          `http://127.0.0.1${path}`,
          { headers: { 'Cf-Access-Jwt-Assertion': accessToken } },
          testEnv(database),
        ),
    }
  }

  it('collections-by-day aggregates CONFIRMED by Nairobi day/channel and excludes REVERSED', async () => {
    const a = await newAccount('C1')
    await postInvoice({ accountId: a.id, total: '1000', label: `col-${a.number}` })
    await confirmPayment({
      accountId: a.id,
      amount: '500',
      ref: `COL-${a.number}-1`,
      method: 'PAYBILL',
      paidAt: '2027-01-14T09:00:00+03:00',
    })
    await confirmPayment({
      accountId: a.id,
      amount: '200',
      ref: `COL-${a.number}-2`,
      method: 'CASH',
      paidAt: '2027-01-14T11:00:00+03:00',
    })
    await confirmPayment({
      accountId: a.id,
      amount: '100',
      ref: `COL-${a.number}-R`,
      method: 'PAYBILL',
      paidAt: '2027-01-14T12:00:00+03:00',
      reversed: true,
    })

    const clock = new AsOfClock('2027-01-16T12:00:00+03:00')
    const report = await runReport(sql, clock, 'collections-by-day', {
      from: '2027-01-14',
      to: '2027-01-14',
    })
    const paybill = report.rows.find((r) => r.channel === 'PAYBILL' && r.day === '2027-01-14')
    const cash = report.rows.find((r) => r.channel === 'CASH' && r.day === '2027-01-14')
    expect(paybill?.total_kes).toBe('500')
    expect(cash?.total_kes).toBe('200')
    expect(report.rows.some((r) => r.day === 'TOTAL')).toBe(true)

    const filtered = await runReport(sql, clock, 'collections-by-day', {
      from: '2027-01-14',
      to: '2027-01-14',
      method: 'CASH',
    })
    expect(filtered.rows.filter((r) => r.day !== 'TOTAL').every((r) => r.channel === 'CASH')).toBe(true)
  })

  it('aged-debtors buckets unpaid balance and disconnection requires §7.2 proof-by-12th', async () => {
    const eligible = await newAccount('E1')
    await postInvoice({
      accountId: eligible.id,
      total: '720',
      label: `elig-${eligible.number}`,
      dueDate: '2027-01-15',
      proofCutoff: '2027-01-12',
    })
    await app.query(
      `INSERT INTO notifications (
         account_id, period, kind, channel, status, provider_message_id,
         dlr_status, delivered_at, body, to_phone
       ) VALUES (
         $1, '2026-12', 'BILL', 'SMS', 'SENT', $2,
         'Success', '2027-01-10T14:00:00+03:00', 'Bill ready', '+254700000302'
       )`,
      [eligible.id, `ATX-elig-${eligible.number}`],
    )

    const noProof = await newAccount('N1')
    await postInvoice({
      accountId: noProof.id,
      total: '720',
      label: `noproof-${noProof.number}`,
      dueDate: '2027-01-15',
      proofCutoff: '2027-01-12',
    })

    const lateDlr = await newAccount('L1')
    await postInvoice({
      accountId: lateDlr.id,
      total: '720',
      label: `latedlr-${lateDlr.number}`,
      dueDate: '2027-01-15',
      proofCutoff: '2027-01-12',
    })
    await app.query(
      `INSERT INTO notifications (
         account_id, period, kind, channel, status, provider_message_id,
         dlr_status, delivered_at, body, to_phone
       ) VALUES (
         $1, '2026-12', 'BILL', 'SMS', 'SENT', $2,
         'Success', '2027-01-13T00:00:00+03:00', 'Bill ready', '+254700000302'
       )`,
      [lateDlr.id, `ATX-late-${lateDlr.number}`],
    )

    const waived = await newAccount('W1')
    await postInvoice({
      accountId: waived.id,
      total: '720',
      label: `waive-${waived.number}`,
      dueDate: '2027-01-15',
      proofCutoff: '2027-01-12',
      noLateFee: true,
    })
    await app.query(
      `INSERT INTO notifications (
         account_id, period, kind, channel, status, provider_message_id,
         dlr_status, delivered_at, body, to_phone
       ) VALUES (
         $1, '2026-12', 'BILL', 'SMS', 'SENT', $2,
         'Success', '2027-01-10T14:00:00+03:00', 'Bill ready', '+254700000302'
       )`,
      [waived.id, `ATX-waive-${waived.number}`],
    )

    const clock = new AsOfClock('2027-01-16T12:00:00+03:00')
    const all = await runReport(sql, clock, 'aged-debtors', {})
    const eligRow = all.rows.find((r) => r.account_number === eligible.number)
    const noProofRow = all.rows.find((r) => r.account_number === noProof.number)
    const lateRow = all.rows.find((r) => r.account_number === lateDlr.number)
    const waiveRow = all.rows.find((r) => r.account_number === waived.number)

    expect(eligRow?.disconnection_eligible).toBe('true')
    expect(eligRow?.disconnection_reason).toBeNull()
    expect(Number(eligRow?.balance_kes)).toBeGreaterThan(0)
    expect(noProofRow?.disconnection_eligible).toBe('false')
    expect(noProofRow?.disconnection_reason).toBe('NO_DELIVERY_PROOF_BY_12TH')
    expect(lateRow?.disconnection_reason).toBe('NO_DELIVERY_PROOF_BY_12TH')
    expect(waiveRow?.disconnection_reason).toBe('DISPUTED_OR_WAIVED')

    const disc = await runReport(sql, clock, 'aged-debtors', { tab: 'disconnection' })
    expect(disc.rows.some((r) => r.account_number === eligible.number)).toBe(true)
    expect(disc.rows.some((r) => r.account_number === noProof.number)).toBe(false)

    // MANUAL notice by the 12th also qualifies.
    const manual = await newAccount('M1')
    await postInvoice({
      accountId: manual.id,
      total: '500',
      label: `man-${manual.number}`,
      dueDate: '2027-01-15',
      proofCutoff: '2027-01-12',
    })
    await app.query(
      `INSERT INTO notifications (
         account_id, period, kind, channel, status, recorded_by, recorded_at, body
       ) VALUES (
         $1, '2026-12', 'BILL', 'MANUAL', 'SENT', $2, '2027-01-12T20:00:00+03:00', 'Hand delivered'
       )`,
      [manual.id, staffId],
    )
    const disc2 = await runReport(sql, clock, 'aged-debtors', { disconnection_eligible: true })
    expect(disc2.rows.some((r) => r.account_number === manual.number)).toBe(true)
  })

  it('unmatched-payments lists UNMATCHED / INTENT_MISMATCH with age >48h flag and masked phone', async () => {
    const paidAt = '2027-01-13T12:00:00+03:00'
    const paymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (
           account_id, amount_kes, method, transaction_ref, paid_at, status, review_reason
         ) VALUES (
           NULL, 350.00, 'STK_PUSH', 'UNM-B302-1', $1::timestamptz, 'UNMATCHED', 'INTENT_MISMATCH'
         ) RETURNING id`,
        [paidAt],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO payment_intents (
         account_id, amount_kes, phone, checkout_request_id, status, payment_id, expires_at
       ) VALUES (
         $1, 350.00, '+254711000302', 'ws_CO_B302_1', 'FAILED', $2, '2027-01-13T12:15:00+03:00'
       )`,
      [(await newAccount('U0')).id, paymentId],
    )
    await app.query(
      `INSERT INTO payments (
         account_id, amount_kes, method, transaction_ref, paid_at, status
       ) VALUES (
         NULL, 100.00, 'PAYBILL', 'UNM-B302-fresh', '2027-01-16T11:00:00+03:00', 'UNMATCHED'
       )`,
    )

    const clock = new AsOfClock('2027-01-16T12:00:00+03:00')
    const report = await runReport(sql, clock, 'unmatched-payments', {})
    const stale = report.rows.find((r) => r.receipt_number === 'UNM-B302-1')
    const fresh = report.rows.find((r) => r.receipt_number === 'UNM-B302-fresh')
    expect(stale?.review_reason).toBe('INTENT_MISMATCH')
    expect(stale?.stale_over_48h).toBe('true')
    expect(stale?.payer_phone).toBe('+2547****0302')
    expect(Number(stale?.age_hours)).toBeGreaterThan(48)
    expect(fresh?.stale_over_48h).toBe('false')
  })

  it('consumption-by-meter-month shows dials, water KES, and exception flags', async () => {
    const a = await newAccount('K1')
    await postInvoice({
      accountId: a.id,
      total: '720',
      label: `cons-${a.number}`,
      period: '2026-12',
      prevReading: '100.000',
      currReading: '106.001',
      usage: '6.001',
      exception: 'NO_ACCESS',
      source: 'ESTIMATED',
    })

    const clock = new AsOfClock('2027-01-16T12:00:00+03:00')
    const report = await runReport(sql, clock, 'consumption-by-meter', {
      period: '2026-12',
      account_number: a.number,
    })
    const row = report.rows.find((r) => r.account_number === a.number)
    expect(row?.meter_serial).toBe('M-B302-001')
    expect(row?.previous_reading).toBe('100.000')
    expect(row?.current_reading).toBe('106.001')
    expect(row?.consumption_m3).toBe('6.001')
    expect(row?.billed_water_kes).toBe('720.00')
    expect(row?.exception_flags).toContain('ESTIMATED')
    expect(row?.exception_flags).toContain('NO_ACCESS')
  })

  it('revenue-vs-collection compares billed vs collected with rate and arrears delta', async () => {
    const a = await newAccount('V1')
    await postInvoice({
      accountId: a.id,
      total: '1000',
      label: `rev-${a.number}`,
      period: '2026-11',
      postedAt: '2026-12-01T09:00:00+03:00',
      dueDate: '2026-12-15',
      proofCutoff: '2026-12-12',
    })
    await confirmPayment({
      accountId: a.id,
      amount: '400',
      ref: `REV-${a.number}`,
      paidAt: '2026-12-10T10:00:00+03:00',
    })

    const clock = new AsOfClock('2027-01-16T12:00:00+03:00')
    const report = await runReport(sql, clock, 'revenue-vs-collection', {
      from_period: '2026-12',
      to_period: '2026-12',
    })
    // Invoice posted Dec 1 → period 2026-12; payment also Dec.
    const row = report.rows.find((r) => r.period === '2026-12')
    expect(row).toBeTruthy()
    expect(Number(row!.billed_kes)).toBeGreaterThanOrEqual(1000)
    expect(Number(row!.collected_kes)).toBeGreaterThanOrEqual(400)
    expect(row!.collection_rate_pct).toMatch(/^\d+\.\d{2}$/)
    expect(row!.arrears_delta_kes).not.toBeNull()
  })

  it('JSON + CSV HTTP endpoints honour RBAC and Content-Disposition / formula safety', async () => {
    const clerk = await staffHttp('BILLING_CLERK')
    const jsonRes = await clerk.get(
      '/admin/reports/collections-by-day?from=2027-01-01&to=2027-01-31',
    )
    expect(jsonRes.status).toBe(200)
    const body = (await jsonRes.json()) as {
      report: string
      columns: { key: string }[]
      rows: Record<string, string | null>[]
    }
    expect(body.report).toBe('collections-by-day')
    expect(body.columns.length).toBeGreaterThan(0)

    const csvRes = await clerk.get('/admin/reports/aged-debtors/csv')
    expect(csvRes.status).toBe(200)
    expect(csvRes.headers.get('content-type')).toMatch(/text\/csv/)
    expect(csvRes.headers.get('content-disposition')).toMatch(/attachment; filename="aged-debtors_/)
    const csvText = await csvRes.text()
    expect(csvText).toContain('Account')
    // Formula-injection neutralization for synthetic customer name "=SUM(1) Synthetic"
    expect(csvText).toContain("'=SUM(1) Synthetic")

    const reader = await staffHttp('READER')
    const forbidden = await reader.get('/admin/reports/unmatched-payments')
    expect(forbidden.status).toBe(403)
  })
})
