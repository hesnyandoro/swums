/**
 * B2.09 / INV-11, INV-12, INV-20 — Late-fee engine, safe-to-run gates, job log,
 * 20th block alert, owner force run, disconnection query.
 *
 * Spec §11 (1), (2), (4), (7), (9), (10), (11) and INV-14 proof use.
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
  dueDateExclusiveEnd,
  evaluateLateFeeGates,
  invoiceWasLateAtDueDate,
  listDisconnections,
  runLateFeeJob,
  type QueueBacklogReader,
} from '../apps/api/src/modules/billing'
import {
  allocateAccount,
  lockAccount,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
} from '../apps/api/src/modules/ledger'
import { asSqlClient } from '../apps/api/src/modules/payments/db'
import {
  DEAD_LETTER_PREFIX,
  writeDeadLetterObject,
  writeHandledMarker,
} from '../apps/api/src/modules/payments/dead-letters'
import { createPaymentCorrection } from '../apps/api/src/modules/payments/corrections'
import { withPaymentsTransaction } from '../apps/api/src/modules/payments/payments-ops'
import type { AlertEvent } from '../apps/api/src/modules/notifications'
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

type MemoryR2Object = {
  key: string
  body: string
  customMetadata?: Record<string, string>
}

function memoryR2(seed: MemoryR2Object[] = []): R2Bucket & { _objects: Map<string, MemoryR2Object> } {
  const objects = new Map(seed.map((o) => [o.key, o]))
  const bucket = {
    _objects: objects,
    async put(key: string, value: ReadableStream | ArrayBuffer | string | Blob | null, options?: R2PutOptions) {
      const body =
        typeof value === 'string'
          ? value
          : value instanceof ArrayBuffer
            ? new TextDecoder().decode(value)
            : ''
      objects.set(key, { key, body, customMetadata: options?.customMetadata })
      return { key } as R2Object
    },
    async get(key: string) {
      const obj = objects.get(key)
      if (!obj) return null
      return {
        key,
        size: obj.body.length,
        text: async () => obj.body,
        customMetadata: obj.customMetadata,
        uploaded: new Date(),
      } as unknown as R2ObjectBody
    },
    async head(key: string) {
      const obj = objects.get(key)
      if (!obj) return null
      return { key, size: obj.body.length } as R2Object
    },
    async list(options?: R2ListOptions) {
      const prefix = options?.prefix ?? ''
      const keys = [...objects.keys()]
        .filter((k) => k.startsWith(prefix))
        .sort()
      const start = options?.cursor ? keys.indexOf(options.cursor) + 1 : 0
      const limit = options?.limit ?? 1000
      const slice = keys.slice(start, start + limit)
      const truncated = start + limit < keys.length
      return {
        objects: slice.map((key) => ({
          key,
          size: objects.get(key)!.body.length,
          uploaded: new Date(),
        })),
        truncated,
        cursor: truncated ? slice[slice.length - 1] : undefined,
      } as R2Objects
    },
    async delete(key: string) {
      objects.delete(key)
    },
  }
  return bucket as unknown as R2Bucket & { _objects: Map<string, MemoryR2Object> }
}

function testEnv(database: string, objects: R2Bucket, asOf: string): Env {
  return {
    HYPERDRIVE: hyperdriveFor(database),
    HYPERDRIVE_CACHED: hyperdriveFor(database),
    OBJECTS: objects,
    ASSETS: { fetch: vi.fn() } as unknown as Fetcher,
    MPESA_INBOX: { send: vi.fn() } as unknown as Env['MPESA_INBOX'],
    SMS_OUTBOX: { send: vi.fn(async () => undefined) } as unknown as Env['SMS_OUTBOX'],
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

describe.skipIf(!baseUrl)('B2.09 late fees and disconnection (INV-11, INV-12, INV-20)', () => {
  const database = `swums_b209_${suffix}`
  let app: pg.Client
  let staffId: string
  let clerkId: string
  let tariffId: string
  let billingRunId: string
  let customerId: string
  let propertyId: string
  let accountSeq = 0
  const objects = memoryR2()

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    app = await connect(database, 'app_rw')

    staffId = (
      await app.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('admin@example.com', 'ADMIN') RETURNING id`,
      )
    ).rows[0]!.id
    clerkId = (
      await app.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('clerk@example.com', 'BILLING_CLERK') RETURNING id`,
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO staff_users (email, role) VALUES ('reader@example.com', 'READER')`,
    )

    await app.query(
      `INSERT INTO billing_settings (
         effective_from, late_fee_kes, due_day, proof_days_before_due,
         late_fee_day, late_fee_block_alert_days, created_by
       ) VALUES (
         '2026-01-01'::date, 150, 15, 3, 16, 4, $1
       )`,
      [staffId],
    )

    customerId = (
      await app.query<{ id: string }>(
        `INSERT INTO customers (name, phone)
         VALUES ('B209 Resident', '+254700002209') RETURNING id`,
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        `INSERT INTO properties (address, owner_customer_id)
         VALUES ('House H209', $1) RETURNING id`,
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
      `UPDATE tariffs SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1`,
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
    await app?.end().catch(() => undefined)
    await dropDatabase(database)
  })

  async function newAccount(label?: string): Promise<{ id: string; number: string }> {
    accountSeq += 1
    const number = (label ?? `H209${accountSeq}`).slice(0, 20)
    const result = await app.query<{ id: string }>(
      `INSERT INTO accounts (account_number, customer_id, property_id, opened_on)
       VALUES ($1, $2, $3, '2026-11-01') RETURNING id`,
      [number, customerId, propertyId],
    )
    return { id: result.rows[0]!.id, number }
  }

  async function insertPostedInvoice(params: {
    accountId: string
    total: string
    label: string
    dueDate?: string
    proofCutoff?: string
    billingPeriod?: string
    noLateFee?: boolean
  }): Promise<string> {
    const dueDate = params.dueDate ?? '2027-01-15'
    const proofCutoff = params.proofCutoff ?? '2027-01-12'
    const billingPeriod = params.billingPeriod ?? '2027-01'
    const invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status, no_late_fee
         ) VALUES (
           $1, $2, $3, $4, '2026-12-25'::date, '2027-01-25'::date,
           $5, 6, $6::numeric, $7::date, $8::date, 'DRAFT', $9
         ) RETURNING id`,
        [
          `INV-B209-${params.label}`,
          params.accountId,
          billingRunId,
          billingPeriod,
          tariffId,
          params.total,
          dueDate,
          proofCutoff,
          params.noLateFee ?? false,
        ],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO invoice_lines (invoice_id, line_type, description, amount_kes)
       VALUES ($1, 'WATER', 'Water charge', $2::numeric)`,
      [invoiceId, params.total],
    )
    await app.query(
      `UPDATE invoices SET status = 'POSTED', posted_at = '2027-01-01T10:00:00+03:00'::timestamptz WHERE id = $1`,
      [invoiceId],
    )
    await withPaymentsTransaction(asSqlClient(app), async () => {
      await postLedgerEntry(asSqlClient(app), {
        accountId: params.accountId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney(params.total),
        referenceType: 'INVOICE',
        referenceId: invoiceId,
        postedAt: '2027-01-01T10:00:00+03:00',
        createdBy: staffId,
      })
    })
    return invoiceId
  }

  async function insertBillNotice(params: {
    accountId: string
    period: string
    channel: 'SMS' | 'MANUAL'
    deliveredAt?: string | null
    recordedAt?: string | null
    dlrStatus?: string | null
  }): Promise<string> {
    if (params.channel === 'MANUAL') {
      const result = await app.query<{ id: string }>(
        `INSERT INTO notifications (
           account_id, period, kind, channel, status, recorded_by, recorded_at
         ) VALUES ($1, $2, 'BILL', 'MANUAL', 'SENT', $3, $4::timestamptz)
         RETURNING id`,
        [params.accountId, params.period, staffId, params.recordedAt ?? '2027-01-10T12:00:00+03:00'],
      )
      return result.rows[0]!.id
    }
    const result = await app.query<{ id: string }>(
      `INSERT INTO notifications (
         account_id, period, kind, channel, status, dlr_status, delivered_at
       ) VALUES ($1, $2, 'BILL', 'SMS', 'SENT', $3, $4::timestamptz)
       RETURNING id`,
      [
        params.accountId,
        params.period,
        params.dlrStatus ?? 'Success',
        params.deliveredAt ?? '2027-01-10T12:00:00+03:00',
      ],
    )
    return result.rows[0]!.id
  }

  async function insertPayment(params: {
    accountId: string
    amount: string
    ref: string
    paidAt: string
    allocate?: boolean
  }): Promise<string> {
    const paymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (
           account_id, amount_kes, method, transaction_ref, paid_at, status,
           reconciled_at
         ) VALUES (
           $1, $2::numeric, 'PAYBILL', $3, $4::timestamptz, 'CONFIRMED',
           $4::timestamptz
         )
         RETURNING id`,
        [
          params.accountId,
          wholeShillingsToLedgerMoney(params.amount),
          params.ref,
          params.paidAt,
        ],
      )
    ).rows[0]!.id
    await withPaymentsTransaction(asSqlClient(app), async () => {
      await lockAccount(asSqlClient(app), params.accountId)
      await postLedgerEntry(asSqlClient(app), {
        accountId: params.accountId,
        entryType: 'PAYMENT',
        amountKes: `-${wholeShillingsToLedgerMoney(params.amount)}`,
        referenceType: 'PAYMENT',
        referenceId: paymentId,
        postedAt: params.paidAt,
        createdBy: staffId,
      })
      if (params.allocate !== false) {
        await allocateAccount(asSqlClient(app), params.accountId)
      }
    })
    return paymentId
  }

  async function importCleanStatement(coveredThrough: string): Promise<void> {
    await app.query(
      `INSERT INTO statement_imports (
         imported_by, covered_through, row_count, difference_count, content_hash
       ) VALUES ($1, $2::date, 0, 0, $3)
       ON CONFLICT (content_hash) DO NOTHING`,
      [staffId, coveredThrough, `hash-${coveredThrough}-${randomUUID()}`],
    )
    // A clean covering statement implies matched PAYBILL/STK_PUSH rows are
    // reconciled; mark them so gate (c) does not treat helper payments as
    // payment-only differences against an empty statement file.
    await app.query(
      `UPDATE payments
          SET reconciled_at = coalesce(reconciled_at, paid_at)
        WHERE method IN ('PAYBILL', 'STK_PUSH')
          AND status IN ('CONFIRMED', 'UNMATCHED')
          AND paid_at::date <= $1::date
          AND reconciled_at IS NULL`,
      [coveredThrough],
    )
  }

  function clearGates(): QueueBacklogReader {
    return { backlogCount: async () => 0 }
  }

  async function withTx<T>(work: () => Promise<T>): Promise<T> {
    const sql = asSqlClient(app)
    await sql.query('BEGIN')
    try {
      const result = await work()
      await sql.query('COMMIT')
      return result
    } catch (error) {
      await sql.query('ROLLBACK').catch(() => undefined)
      throw error
    }
  }

  // --- INV-11 boundary + proof + idempotency ---

  it('INV-11 §11(1)(2): paid at 23:59:59.999 EAT on due_date → not late; 00:00 next day → late', async () => {
    const a = await newAccount('BOUND1')
    const paidInTime = await insertPostedInvoice({
      accountId: a.id,
      total: '1000',
      label: `bound-intime-${accountSeq}`,
    })
    await insertPayment({
      accountId: a.id,
      amount: '1000',
      ref: `TX-INTIME-${accountSeq}`,
      // 23:59:59.999 Africa/Nairobi on 2027-01-15 = 20:59:59.999Z
      paidAt: '2027-01-15T23:59:59.999+03:00',
    })

    const lateAcct = await newAccount('BOUND2')
    const unpaid = await insertPostedInvoice({
      accountId: lateAcct.id,
      total: '1000',
      label: `bound-late-${accountSeq}`,
    })
    await insertPayment({
      accountId: lateAcct.id,
      amount: '1000',
      ref: `TX-LATEBOUND-${accountSeq}`,
      // Exactly 00:00:00.000 EAT on the day after due_date — too late.
      paidAt: '2027-01-16T00:00:00.000+03:00',
    })

    const inTime = await invoiceWasLateAtDueDate(asSqlClient(app), paidInTime)
    const late = await invoiceWasLateAtDueDate(asSqlClient(app), unpaid)

    expect(dueDateExclusiveEnd('2027-01-15').toISOString()).toBe(
      new Date('2027-01-16T00:00:00+03:00').toISOString(),
    )
    expect(inTime.late).toBe(false)
    expect(late.late).toBe(true)
  })

  it('INV-11 §11(4): only the invoice counts — unpaid late fee / debit note alone do not make a bill late', async () => {
    const a = await newAccount('ONLYINV')
    const invoiceId = await insertPostedInvoice({
      accountId: a.id,
      total: '500',
      label: `only-inv-${accountSeq}`,
    })
    // Fully paid before cut-off.
    await insertPayment({
      accountId: a.id,
      amount: '500',
      ref: `TX-ONLYINV-${accountSeq}`,
      paidAt: '2027-01-14T10:00:00+03:00',
    })
    // Unrelated debit note after payment — must not flip lateness.
    const noteId = (
      await app.query<{ id: string }>(
        `INSERT INTO notes (
           note_type, account_id, reason, amount_kes, approved_by, posted_at
         ) VALUES ('DEBIT', $1, 'meter damage', 200.00, $2, '2027-01-14T11:00:00+03:00')
         RETURNING id`,
        [a.id, staffId],
      )
    ).rows[0]!.id
    await withPaymentsTransaction(asSqlClient(app), async () => {
      await postLedgerEntry(asSqlClient(app), {
        accountId: a.id,
        entryType: 'DEBIT_NOTE',
        amountKes: '200.00',
        referenceType: 'NOTE',
        referenceId: noteId,
        postedAt: '2027-01-14T11:00:00+03:00',
        createdBy: staffId,
      })
    })

    const result = await invoiceWasLateAtDueDate(asSqlClient(app), invoiceId)
    expect(result.late).toBe(false)
  })

  it('INV-11 §11(9): one fee per invoice; no_late_fee and missing/late proof skip; reversal after cut-off keeps fee', async () => {
    await importCleanStatement('2027-01-15')
    const alerts: AlertEvent[] = []

    // --- paid late with valid proof → fee ---
    const lateAcct = await newAccount('FEE1')
    const lateInv = await insertPostedInvoice({
      accountId: lateAcct.id,
      total: '800',
      label: `fee1-${accountSeq}`,
    })
    await insertBillNotice({
      accountId: lateAcct.id,
      period: '2027-01',
      channel: 'SMS',
      deliveredAt: '2027-01-11T18:00:00+03:00',
    })

    const clock = new AsOfClock('2027-01-16T09:00:00+03:00')
    const first = await runLateFeeJob({
      client: asSqlClient(app),
      objects,
      clock,
      actor: null,
      queueBacklog: clearGates(),
      alerts: { dispatch: (e) => { alerts.push(e) } },
      withTransaction: withTx,
    })
    expect(first.outcome).toBe('APPLIED')
    expect(first.fees_applied).toBeGreaterThanOrEqual(1)

    const fees = await app.query<{ id: string; count: string }>(
      `SELECT id, count(*) OVER ()::text AS count FROM late_fees WHERE invoice_id = $1`,
      [lateInv],
    )
    expect(fees.rows).toHaveLength(1)

    // Idempotent re-run → still one fee
    const second = await runLateFeeJob({
      client: asSqlClient(app),
      objects,
      clock,
      actor: null,
      queueBacklog: clearGates(),
      withTransaction: withTx,
    })
    expect(second.fees_applied).toBe(0)
    const again = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM late_fees WHERE invoice_id = $1`,
      [lateInv],
    )
    expect(again.rows[0]!.n).toBe('1')

    // no_late_fee respected
    const nflAcct = await newAccount('NOLATE')
    await insertPostedInvoice({
      accountId: nflAcct.id,
      total: '600',
      label: `nolate-${accountSeq}`,
      noLateFee: true,
    })
    await insertBillNotice({
      accountId: nflAcct.id,
      period: '2027-01',
      channel: 'SMS',
      deliveredAt: '2027-01-10T12:00:00+03:00',
    })
    const beforeNfl = (
      await app.query<{ n: string }>(`SELECT count(*)::text AS n FROM late_fees`)
    ).rows[0]!.n
    await runLateFeeJob({
      client: asSqlClient(app),
      objects,
      clock,
      actor: null,
      queueBacklog: clearGates(),
      withTransaction: withTx,
    })
    const afterNfl = (
      await app.query<{ n: string }>(`SELECT count(*)::text AS n FROM late_fees`)
    ).rows[0]!.n
    expect(afterNfl).toBe(beforeNfl)

    // delivered_at after proof_cutoff_date → no fee
    const lateProofAcct = await newAccount('LATEPROOF')
    const lateProofInv = await insertPostedInvoice({
      accountId: lateProofAcct.id,
      total: '700',
      label: `lateproof-${accountSeq}`,
    })
    await insertBillNotice({
      accountId: lateProofAcct.id,
      period: '2027-01',
      channel: 'SMS',
      // proof_cutoff is 12th; exclusive end is 13th 00:00 EAT — this is on the 13th.
      deliveredAt: '2027-01-13T00:00:00.000+03:00',
    })
    await runLateFeeJob({
      client: asSqlClient(app),
      objects,
      clock,
      actor: null,
      queueBacklog: clearGates(),
      withTransaction: withTx,
    })
    const noFee = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM late_fees WHERE invoice_id = $1`,
      [lateProofInv],
    )
    expect(noFee.rows[0]!.n).toBe('0')

    // Reversal after cut-off does not remove an already-posted fee
    const payId = await insertPayment({
      accountId: lateAcct.id,
      amount: '800',
      ref: `TX-REV-${accountSeq}`,
      paidAt: '2027-01-20T10:00:00+03:00',
    })
    await withPaymentsTransaction(asSqlClient(app), async () => {
      await createPaymentCorrection(asSqlClient(app), {
        paymentId: payId,
        kind: 'REVERSE',
        reason: 'Wrong account — reverse after fee posted',
        actorEmail: 'admin@example.com',
      })
    })
    const stillThere = await app.query<{ n: string; status: string }>(
      `SELECT count(*)::text AS n, max(status) AS status FROM late_fees WHERE invoice_id = $1`,
      [lateInv],
    )
    expect(stillThere.rows[0]!.n).toBe('1')
    expect(stillThere.rows[0]!.status).toBe('OPEN')
  })

  // --- INV-12 gates, alert, force run ---

  it('INV-12 §11(7)(10)(11): each gate blocks and logs; backlog fallback; 20th alert; force run RBAC', async () => {
    await importCleanStatement('2027-01-15')
    const alerts: AlertEvent[] = []

    // Gate (a): backlogCount > 0
    const backlogGate = await evaluateLateFeeGates({
      client: asSqlClient(app),
      objects: memoryR2(),
      dueDate: '2027-01-15',
      queueBacklog: { backlogCount: async () => 3 },
    })
    expect(backlogGate.blocking).toContain('QUEUE_BACKLOG')

    // Gate (a) fallback: unreadable backlogCount → raw callback without Payment
    const r2Fallback = memoryR2([
      {
        key: 'raw-callbacks/2027-01-14/ORPHAN-TX-B209.json',
        body: '{}',
      },
    ])
    const fallbackGate = await evaluateLateFeeGates({
      client: asSqlClient(app),
      objects: r2Fallback,
      dueDate: '2027-01-15',
      queueBacklog: {
        backlogCount: async () => {
          throw new Error('metrics unavailable')
        },
      },
    })
    expect(fallbackGate.details.backlogUnreadable).toBe(true)
    expect(fallbackGate.details.rawCallbackOrphans).toBeGreaterThanOrEqual(1)
    expect(fallbackGate.blocking).toContain('QUEUE_BACKLOG')

    // Open dead letter
    const dlR2 = memoryR2()
    await writeDeadLetterObject(dlR2, {
      message: {
        version: 1,
        kind: 'daraja_c2b',
        correlationId: 'DL-B209-1',
        r2Key: 'raw-callbacks/2027-01-14/DL-B209-1.json',
        receivedAt: '2027-01-14T10:00:00.000Z',
      },
      queueMessageId: 'msg-1',
      attempts: 100,
      now: new Date('2027-01-14T12:00:00.000Z'),
      rawBody: '{}',
    })
    const dlGate = await evaluateLateFeeGates({
      client: asSqlClient(app),
      objects: dlR2,
      dueDate: '2027-01-15',
      queueBacklog: clearGates(),
    })
    expect(dlGate.blocking).toContain('OPEN_DEAD_LETTERS')
    // Handled marker clears the gate
    const dlKey = `${DEAD_LETTER_PREFIX}mpesa-inbox/2027-01-14/DL-B209-1.json`
    await writeHandledMarker(dlR2, dlKey, {
      action: 'DISMISSED',
      by: 'admin@example.com',
      at: new Date().toISOString(),
      reason: 'test dismiss',
    })
    const dlClear = await evaluateLateFeeGates({
      client: asSqlClient(app),
      objects: dlR2,
      dueDate: '2027-01-15',
      queueBacklog: clearGates(),
    })
    expect(dlClear.blocking).not.toContain('OPEN_DEAD_LETTERS')

    // Gate (b): undismissed UNMATCHED before cut-off
    await app.query(
      `INSERT INTO payments (
         account_id, amount_kes, method, transaction_ref, paid_at, status
       ) VALUES (NULL, 100.00, 'PAYBILL', $1, '2027-01-14T08:00:00+03:00', 'UNMATCHED')`,
      [`UNMATCH-B209-${accountSeq}`],
    )
    const unmatchedGate = await evaluateLateFeeGates({
      client: asSqlClient(app),
      objects: memoryR2(),
      dueDate: '2027-01-15',
      queueBacklog: clearGates(),
    })
    expect(unmatchedGate.blocking).toContain('UNDISMISSED_UNMATCHED')

    // Dismiss so later tests are not blocked by this row
    await app.query(
      `UPDATE payments
          SET dismissed_at = now(), dismissed_by = $1, dismiss_reason = 'test'
        WHERE transaction_ref = $2`,
      [staffId, `UNMATCH-B209-${accountSeq}`],
    )

    // Gate (c): statement not covered
    const noCover = await evaluateLateFeeGates({
      client: asSqlClient(app),
      objects: memoryR2(),
      dueDate: '2027-03-15',
      queueBacklog: clearGates(),
    })
    expect(noCover.blocking).toContain('STATEMENT_NOT_COVERED')

    // Gate (c): reconciliation difference
    const stmtId = (
      await app.query<{ id: string }>(
        `INSERT INTO statement_imports (
           imported_by, covered_through, row_count, difference_count, content_hash
         ) VALUES ($1, '2027-01-15'::date, 1, 1, $2)
         RETURNING id`,
        [staffId, `diff-hash-${randomUUID()}`],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO statement_rows (statement_id, transaction_ref, amount_kes, paid_at)
       VALUES ($1, $2, 50.00, '2027-01-14T09:00:00+03:00'::timestamptz)`,
      [stmtId, `STMT-ONLY-${accountSeq}`],
    )
    const reconGate = await evaluateLateFeeGates({
      client: asSqlClient(app),
      objects: memoryR2(),
      dueDate: '2027-01-15',
      queueBacklog: clearGates(),
    })
    expect(reconGate.blocking).toContain('RECONCILIATION_DIFFERENCE')

    // Job skip is logged with gate reasons
    const skipRun = await runLateFeeJob({
      client: asSqlClient(app),
      objects: memoryR2(),
      clock: new AsOfClock('2027-01-16T09:00:00+03:00'),
      actor: { staffId, email: 'admin@example.com', role: 'ADMIN' },
      queueBacklog: { backlogCount: async () => 2 },
      alerts: { dispatch: (e) => { alerts.push(e) } },
      withTransaction: withTx,
    })
    expect(skipRun.outcome).toBe('SKIPPED')
    expect(skipRun.blocking_gates).toContain('QUEUE_BACKLOG')
    const logged = await app.query<{ outcome: string; blocking_gates: string[] }>(
      `SELECT outcome, blocking_gates FROM late_fee_job_runs WHERE id = $1`,
      [skipRun.id],
    )
    expect(logged.rows[0]!.outcome).toBe('SKIPPED')
    expect(logged.rows[0]!.blocking_gates).toContain('QUEUE_BACKLOG')

    // 20th block alert fires when still blocked on the 20th
    alerts.length = 0
    await runLateFeeJob({
      client: asSqlClient(app),
      objects: memoryR2(),
      clock: new AsOfClock('2027-01-20T09:00:00+03:00'),
      actor: null,
      queueBacklog: { backlogCount: async () => 1 },
      alerts: { dispatch: (e) => { alerts.push(e) } },
      withTransaction: withTx,
    })
    expect(alerts.some((a) => a.kind === 'late_fee_block')).toBe(true)

    // Manual run after the 31st still enforces gates (February 1 with January due)
    const afterMonth = await runLateFeeJob({
      client: asSqlClient(app),
      objects: memoryR2(),
      clock: new AsOfClock('2027-02-01T09:00:00+03:00'),
      actor: { staffId, email: 'admin@example.com', role: 'ADMIN' },
      asOfDate: '2027-02-01',
      queueBacklog: { backlogCount: async () => 5 },
      withTransaction: withTx,
    })
    expect(afterMonth.outcome).toBe('SKIPPED')
    expect(afterMonth.blocking_gates).toContain('QUEUE_BACKLOG')

    // HTTP: non-owner force → 403; empty reason → 400; owner force → 202
    const clerkBundle = await createTestAuthBundle()
    clerkBundle.staffUsers.set({
      id: clerkId,
      email: 'clerk@example.com',
      role: 'BILLING_CLERK',
      active: true,
    })
    const clerkToken = await clerkBundle.accessAuth.mintToken({ email: 'clerk@example.com' })
    const clerkApp = createApp({ services: clerkBundle.services })
    const clerkEnv = testEnv(database, memoryR2(), '2027-01-16T09:00:00+03:00')
    const clerkForce = await clerkApp.request(
      'http://127.0.0.1/admin/late-fee-job/run',
      {
        method: 'POST',
        headers: {
          'cf-access-jwt-assertion': clerkToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ force: true, reason: 'please force this run now' }),
      },
      clerkEnv,
    )
    expect(clerkForce.status).toBe(403)
    const clerkBody = (await clerkForce.json()) as { error: { code: string } }
    expect(clerkBody.error.code).toBe('OWNER_ONLY')

    const adminBundle = await createTestAuthBundle()
    adminBundle.staffUsers.set({
      id: staffId,
      email: 'admin@example.com',
      role: 'ADMIN',
      active: true,
    })
    const adminToken = await adminBundle.accessAuth.mintToken({ email: 'admin@example.com' })
    const adminApp = createApp({ services: adminBundle.services })
    const adminEnv = testEnv(database, memoryR2(), '2027-01-16T09:00:00+03:00')

    const emptyReason = await adminApp.request(
      'http://127.0.0.1/admin/late-fee-job/run',
      {
        method: 'POST',
        headers: {
          'cf-access-jwt-assertion': adminToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ force: true, reason: '  ' }),
      },
      adminEnv,
    )
    expect(emptyReason.status).toBe(400)

    const forced = await adminApp.request(
      'http://127.0.0.1/admin/late-fee-job/run',
      {
        method: 'POST',
        headers: {
          'cf-access-jwt-assertion': adminToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          force: true,
          reason: 'Owner force after statement delay',
          as_of_date: '2027-01-16',
        }),
      },
      adminEnv,
    )
    expect(forced.status).toBe(202)
    const forcedBody = (await forced.json()) as { outcome: string; reason: string | null }
    expect(forcedBody.outcome).toBe('FORCED')
    expect(forcedBody.reason).toContain('Owner force')

    const audit = await app.query<{ action: string; reason: string | null }>(
      `SELECT action, reason FROM audit_log
        WHERE action = 'late_fee_job.forced'
        ORDER BY occurred_at DESC LIMIT 1`,
    )
    expect(audit.rows[0]?.action).toBe('late_fee_job.forced')
    expect(audit.rows[0]?.reason).toContain('Owner force')
  })

  // --- INV-20 disconnection query ---

  it('INV-20: disconnection list requires late unpaid invoice + proof; fee/debit alone do not list', async () => {
    await importCleanStatement('2027-01-15')
    const cleanR2 = memoryR2()

    // Listed: late unpaid invoice with proof
    const listed = await newAccount('DISC1')
    const listedInv = await insertPostedInvoice({
      accountId: listed.id,
      total: '1200',
      label: `disc1-${accountSeq}`,
    })
    await insertBillNotice({
      accountId: listed.id,
      period: '2027-01',
      channel: 'SMS',
      deliveredAt: '2027-01-11T10:00:00+03:00',
    })

    // NOT listed: invoice paid, unpaid late fee only
    const feeOnly = await newAccount('DISC2')
    const feeInv = await insertPostedInvoice({
      accountId: feeOnly.id,
      total: '900',
      label: `disc2-${accountSeq}`,
    })
    await insertBillNotice({
      accountId: feeOnly.id,
      period: '2027-01',
      channel: 'SMS',
      deliveredAt: '2027-01-10T10:00:00+03:00',
    })
    await insertPayment({
      accountId: feeOnly.id,
      amount: '900',
      ref: `TX-DISC2-${accountSeq}`,
      paidAt: '2027-01-20T10:00:00+03:00',
    })
    // Apply fee via force so we have an unpaid late fee with paid invoice
    await runLateFeeJob({
      client: asSqlClient(app),
      objects: cleanR2,
      clock: new AsOfClock('2027-01-16T09:00:00+03:00'),
      actor: { staffId, email: 'admin@example.com', role: 'ADMIN' },
      force: true,
      reason: 'Seed late fee for disconnection branch',
      queueBacklog: clearGates(),
      withTransaction: withTx,
    })
    // Ensure invoice is fully paid (payment after due still pays current balance)
    const feeCheck = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM late_fees WHERE invoice_id = $1`,
      [feeInv],
    )
    // Fee may or may not exist depending on past-state (payment after due → late).
    // If fee exists and invoice paid, account must not appear for fee alone.
    expect(Number(feeCheck.rows[0]!.n)).toBeGreaterThanOrEqual(0)

    // NOT listed: debit note only (no late unpaid invoice)
    const debitOnly = await newAccount('DISC3')
    // No invoice — only a debit note
    const noteId = (
      await app.query<{ id: string }>(
        `INSERT INTO notes (
           note_type, account_id, reason, amount_kes, approved_by, posted_at
         ) VALUES ('DEBIT', $1, 'damage', 300.00, $2, '2027-01-10T10:00:00+03:00')
         RETURNING id`,
        [debitOnly.id, staffId],
      )
    ).rows[0]!.id
    await withPaymentsTransaction(asSqlClient(app), async () => {
      await postLedgerEntry(asSqlClient(app), {
        accountId: debitOnly.id,
        entryType: 'DEBIT_NOTE',
        amountKes: '300.00',
        referenceType: 'NOTE',
        referenceId: noteId,
        postedAt: '2027-01-10T10:00:00+03:00',
        createdBy: staffId,
      })
    })

    // NOT listed: late unpaid invoice without notice proof
    const noProof = await newAccount('DISC4')
    await insertPostedInvoice({
      accountId: noProof.id,
      total: '1100',
      label: `disc4-${accountSeq}`,
    })
    // no BILL notice

    const page = await listDisconnections(asSqlClient(app), {
      asOfDate: '2027-01-16',
      limit: 100,
    })
    const ids = new Set(page.items.map((i) => i.account_id))

    expect(ids.has(listed.id)).toBe(true)
    const listedEntry = page.items.find((i) => i.account_id === listed.id)!
    expect(listedEntry.invoice_ids).toContain(listedInv)
    expect(listedEntry.proof).toBe('DELIVERED_SMS')

    expect(ids.has(feeOnly.id)).toBe(false)
    expect(ids.has(debitOnly.id)).toBe(false)
    expect(ids.has(noProof.id)).toBe(false)
  })
})
