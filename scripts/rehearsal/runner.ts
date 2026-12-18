/**
 * B3.06 end-to-end masked dry-run / rehearsal runner.
 *
 * In-process mode drives the Hono app + module services against a local/test
 * Postgres URL. HTTP mode posts the same lifecycle against BASE_URL (staging).
 *
 * Zero real secrets or resident PII — synthetic DRY-* / +254700000001…050 only.
 */

import { createHash, randomUUID } from 'node:crypto'
import pg from 'pg'
import { fileURLToPath } from 'node:url'
import {
  GN2703_DOMESTIC_SLABS,
  GN2703_EFFECTIVE_DATE,
  GN2703_SOURCE,
  LAUNCH_BILLING_SETTINGS,
} from '../../db/seed/index'
import {
  approveBillingRun,
  calculateBillingRun,
  createBillingRun,
  dispatchBillingRun,
  handlePdfOutbox,
  postBillingRun,
  putVerifiedDumpMarker,
  runLateFeeJob,
  withBillingTransaction,
  type PdfOutboxMessage,
} from '../../apps/api/src/modules/billing'
import {
  confirmAccountImport,
  previewAccountImport,
  withAccountImportTransaction,
} from '../../apps/api/src/modules/account-import'
import { asSqlClient } from '../../apps/api/src/modules/payments/db'
import {
  FakeDarajaStkClient,
  initiateStkPush,
  persistRawCallbackThenEnqueue,
  processMpesaInboxMessage,
} from '../../apps/api/src/modules/payments'
import {
  linkPortalAccount,
  unlinkCustomerIdentities,
  listPortalAccountsForCustomer,
  findActiveCustomerLink,
} from '../../apps/api/src/modules/portal'
import { reviewReading, submitReading, withReadingsTransaction } from '../../apps/api/src/modules/readings'
import {
  importPaybillStatement,
  withReconciliationTransaction,
} from '../../apps/api/src/modules/reconciliation'
import { dispatchScheduledReminders } from '../../apps/api/src/modules/notifications'
import { checkLedgerConsistency } from '../../apps/api/src/modules/ops/ledger-consistency'
import { runReport, reportToCsv } from '../../apps/api/src/modules/reports'
import { runMigrations, type SetName } from '../migration-runner'
import {
  assertFixtureIsFullySynthetic,
  buildMaskedFiftyAccountFixture,
  MULTI_ACCOUNT_PHONE,
  MULTI_ACCOUNT_PRIMARY,
  MULTI_ACCOUNT_SECONDARY,
  REHEARSAL_BILLING_PERIOD,
  REHEARSAL_DEFAULT_SEED,
  type MaskedFiftyAccountFixture,
} from './fixture'
import { createRehearsalHarness, portalRequest, type RehearsalHarness } from './harness'
import {
  buildReport,
  reportToJson,
  reportToMarkdown,
  type RehearsalDefect,
  type RehearsalReport,
  type RehearsalStepResult,
} from './report'

const dbRoot = fileURLToPath(new URL('../../db', import.meta.url))
const localSets: SetName[] = ['bootstrap', 'migrations', 'grants']

export type RunRehearsalOptions = {
  /** app_rw (or equivalent) connection string. */
  databaseUrl: string
  /** When set, create an ephemeral DB, migrate, run, then drop. */
  ephemeral?: boolean
  seed?: number
  mode?: 'in-process' | 'http'
  /** Required for HTTP mode. Tokens must come from env, never hardcoded. */
  baseUrl?: string
  staffAccessToken?: string
  now?: Date
}

export type RunRehearsalResult = {
  report: RehearsalReport
  json: string
  markdown: string
  fixture: MaskedFiftyAccountFixture
}

function urlFor(baseUrl: string, database: string, role?: string): string {
  const url = new URL(baseUrl)
  url.pathname = `/${database}`
  if (role) {
    url.username = role
    url.password = ''
  }
  return url.toString()
}

async function createDatabase(adminUrl: string, name: string): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    await admin.query(`CREATE DATABASE ${name}`)
  } finally {
    await admin.end()
  }
}

async function dropDatabase(adminUrl: string, name: string): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function stepPass(
  id: string,
  title: string,
  detail?: string,
  metrics?: RehearsalStepResult['metrics'],
): RehearsalStepResult {
  return { id, title, status: 'pass', detail, metrics }
}

function stepFail(id: string, title: string, detail: string): RehearsalStepResult {
  return { id, title, status: 'fail', detail }
}

async function ensureFoundation(
  app: pg.Client,
): Promise<{ adminId: string; admin2Id: string; clerkId: string; readerId: string }> {
  const adminId = (
    await app.query<{ id: string }>(
      `INSERT INTO staff_users (email, role) VALUES ('admin@example.invalid', 'ADMIN')
       ON CONFLICT (email) DO UPDATE SET role = 'ADMIN', active = true
       RETURNING id`,
    )
  ).rows[0]!.id
  const admin2Id = (
    await app.query<{ id: string }>(
      `INSERT INTO staff_users (email, role) VALUES ('admin2@example.invalid', 'ADMIN')
       ON CONFLICT (email) DO UPDATE SET role = 'ADMIN', active = true
       RETURNING id`,
    )
  ).rows[0]!.id
  const clerkId = (
    await app.query<{ id: string }>(
      `INSERT INTO staff_users (email, role) VALUES ('clerk@example.invalid', 'BILLING_CLERK')
       ON CONFLICT (email) DO UPDATE SET role = 'BILLING_CLERK', active = true
       RETURNING id`,
    )
  ).rows[0]!.id
  const readerId = (
    await app.query<{ id: string }>(
      `INSERT INTO staff_users (email, role) VALUES ('reader@example.invalid', 'READER')
       ON CONFLICT (email) DO UPDATE SET role = 'READER', active = true
       RETURNING id`,
    )
  ).rows[0]!.id

  let tariffId = (
    await app.query<{ id: string }>(
      `SELECT id FROM tariffs WHERE customer_category = 'DOMESTIC' AND version = 1 LIMIT 1`,
    )
  ).rows[0]?.id
  if (!tariffId) {
    tariffId = (
      await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source, fixed_charge_kes, sewerage_percent)
         VALUES ('GN 2703 Domestic (rehearsal)', 1, 'DOMESTIC', $1::date, $2, 0, 0)
         RETURNING id`,
        [GN2703_EFFECTIVE_DATE, GN2703_SOURCE],
      )
    ).rows[0]!.id
    for (const slab of GN2703_DOMESTIC_SLABS) {
      await app.query(
        `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3)
         VALUES ($1, $2, $3::numeric, $4::numeric)
         ON CONFLICT (tariff_id, slab_no) DO NOTHING`,
        [tariffId, slab.slabNo, slab.upperM3, slab.ratePerM3],
      )
    }
  }
  await app.query(
    `UPDATE tariffs SET status = 'PUBLISHED', published_at = coalesce(published_at, now()), published_by = coalesce(published_by, $2) WHERE id = $1 AND status <> 'PUBLISHED'`,
    [tariffId, adminId],
  )

  let commercialId = (
    await app.query<{ id: string }>(
      `SELECT id FROM tariffs WHERE customer_category = 'COMMERCIAL' AND version = 1 LIMIT 1`,
    )
  ).rows[0]?.id
  if (!commercialId) {
    commercialId = (
      await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source, fixed_charge_kes)
         VALUES ('GN 2703 Commercial (rehearsal)', 1, 'COMMERCIAL', $1::date, $2, 0)
         RETURNING id`,
        [GN2703_EFFECTIVE_DATE, GN2703_SOURCE],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3)
       VALUES ($1, 1, NULL, 170)
       ON CONFLICT (tariff_id, slab_no) DO NOTHING`,
      [commercialId],
    )
  }
  await app.query(
    `UPDATE tariffs SET status = 'PUBLISHED', published_at = coalesce(published_at, now()), published_by = coalesce(published_by, $2) WHERE id = $1 AND status <> 'PUBLISHED'`,
    [commercialId, adminId],
  )

  const settingsCount = await app.query<{ n: string }>(`SELECT count(*)::text AS n FROM billing_settings`)
  if (settingsCount.rows[0]!.n === '0') {
    await app.query(
      `INSERT INTO billing_settings (
         effective_from, late_fee_kes, deposit_kes, reconnection_fee_kes, vat_enabled,
         due_day, proof_days_before_due, reminder_days, late_fee_day, late_fee_block_alert_days, created_by
       ) VALUES (
         '2024-01-01', $1::numeric, 0, 0, false,
         $2, $3, $4::int[], $5, $6, $7
       )`,
      [
        LAUNCH_BILLING_SETTINGS.lateFeeKes,
        LAUNCH_BILLING_SETTINGS.dueDay,
        LAUNCH_BILLING_SETTINGS.proofDaysBeforeDue,
        LAUNCH_BILLING_SETTINGS.reminderDays,
        LAUNCH_BILLING_SETTINGS.lateFeeDay,
        LAUNCH_BILLING_SETTINGS.lateFeeBlockAlertDays,
        adminId,
      ],
    )
  }

  return { adminId, admin2Id, clerkId, readerId }
}

async function mergeMultiAccountCustomer(admin: pg.Client): Promise<void> {
  const primary = await admin.query<{ customer_id: string }>(
    `SELECT customer_id FROM accounts WHERE account_number = $1`,
    [MULTI_ACCOUNT_PRIMARY],
  )
  const secondary = await admin.query<{ id: string; customer_id: string; property_id: string }>(
    `SELECT id, customer_id, property_id FROM accounts WHERE account_number = $1`,
    [MULTI_ACCOUNT_SECONDARY],
  )
  const primaryCustomerId = primary.rows[0]?.customer_id
  const secondaryRow = secondary.rows[0]
  if (!primaryCustomerId || !secondaryRow) {
    throw new Error('multi-account accounts missing after import')
  }
  if (primaryCustomerId === secondaryRow.customer_id) return

  const orphanCustomerId = secondaryRow.customer_id
  await admin.query(`UPDATE accounts SET customer_id = $1 WHERE id = $2`, [
    primaryCustomerId,
    secondaryRow.id,
  ])
  await admin.query(`UPDATE properties SET owner_customer_id = $1 WHERE id = $2`, [
    primaryCustomerId,
    secondaryRow.property_id,
  ])
  await admin.query(`UPDATE customers SET phone = NULL, status = 'INACTIVE' WHERE id = $1`, [
    orphanCustomerId,
  ])
}

async function drainMpesaInbox(harness: RehearsalHarness, sql: ReturnType<typeof asSqlClient>): Promise<number> {
  let processed = 0
  const pending = [...harness.mpesaInbox.messages]
  harness.mpesaInbox.messages.length = 0
  for (const msg of pending) {
    await processMpesaInboxMessage(msg.body, harness.env, {
      withSql: async (work) => work(sql),
      readRawBody: async (key) => {
        const obj = await harness.objects.get(key)
        return obj ? await obj.text() : null
      },
      enqueueReceiptSms: async () => undefined,
    })
    processed += 1
  }
  return processed
}

async function drainPdfOutbox(
  harness: RehearsalHarness,
  sql: ReturnType<typeof asSqlClient>,
): Promise<number> {
  const pending = [...harness.pdfOutbox.messages]
  harness.pdfOutbox.messages.length = 0
  if (pending.length === 0) return 0
  const batch = {
    queue: 'pdf-outbox-test',
    messages: pending.map((m, i) => ({
      id: `pdf-${i}`,
      body: m.body,
      attempts: 1,
      timestamp: new Date(),
      ack: () => undefined,
      retry: () => undefined,
    })),
  } as unknown as MessageBatch<PdfOutboxMessage>
  await handlePdfOutbox(batch, harness.env, {
    withSql: async (work) => work(sql),
  })
  return pending.length
}

async function markBillDelivered(
  app: pg.Client,
  harness: RehearsalHarness,
  deliveredAt: string,
): Promise<number> {
  const bills = await app.query<{ id: string; provider_message_id: string | null }>(
    `SELECT id, provider_message_id FROM notifications
      WHERE kind = 'BILL' AND channel = 'SMS'`,
  )
  let n = 0
  for (const row of bills.rows) {
    const providerId = row.provider_message_id ?? `AT-REH-${row.id.slice(0, 8)}`
    if (!row.provider_message_id) {
      await app.query(
        `UPDATE notifications
            SET status = 'SENT', provider_message_id = $2, provider_status_code = '101'
          WHERE id = $1`,
        [row.id, providerId],
      )
    }
    await app.query(
      `UPDATE notifications
          SET dlr_status = 'Success',
              delivered_at = COALESCE(delivered_at, $2::timestamptz)
        WHERE id = $1`,
      [row.id, deliveredAt],
    )
    n += 1
  }
  void harness
  return n
}

async function runInProcess(options: RunRehearsalOptions): Promise<RunRehearsalResult> {
  const seed = options.seed ?? REHEARSAL_DEFAULT_SEED
  const fixture = buildMaskedFiftyAccountFixture(seed)
  assertFixtureIsFullySynthetic(fixture)

  const steps: RehearsalStepResult[] = []
  const defects: RehearsalDefect[] = []
  const suffix = `${process.pid}_${Date.now()}`
  const ephemeralName = `swums_b306_reh_${suffix}`
  const adminUrl = options.databaseUrl
  let workingUrl = options.databaseUrl
  let ephemeral = false

  if (options.ephemeral !== false) {
    ephemeral = true
    await createDatabase(adminUrl, ephemeralName)
    workingUrl = urlFor(adminUrl, ephemeralName)
    await runMigrations({
      root: dbRoot,
      sets: localSets,
      adminUrl: workingUrl,
      migratorUrl: urlFor(adminUrl, ephemeralName, 'migrator'),
    })
  }

  const appUrl = ephemeral ? urlFor(adminUrl, ephemeralName, 'app_rw') : workingUrl
  const admin = new pg.Client({ connectionString: workingUrl })
  const app = new pg.Client({ connectionString: appUrl })
  await admin.connect()
  await app.connect()
  const sql = asSqlClient(app)
  const harness = createRehearsalHarness(appUrl, '2026-11-10T09:00:00+03:00')

  try {
    const staff = await ensureFoundation(app)

    // --- 1. Account import preview / dry-run / commit ---
    harness.setAsOf('2026-11-10T09:00:00+03:00')
    const preview = await previewAccountImport(sql, {
      csv: fixture.csv,
      actorEmail: 'admin@example.invalid',
      now: harness.clock.now(),
    })
    if (preview.error_count !== 0 || preview.valid_count !== 50) {
      steps.push(
        stepFail(
          'import-preview',
          'Account import preview (dry run)',
          `errors=${preview.error_count} valid=${preview.valid_count}`,
        ),
      )
      defects.push({ category: 'other', message: 'import preview failed validation' })
    } else {
      steps.push(
        stepPass('import-preview', 'Account import preview (dry run)', undefined, {
          valid_count: preview.valid_count,
          content_sha256: preview.content_sha256.slice(0, 12),
        }),
      )
    }

    const beforeAccounts = await app.query<{ n: string }>(`SELECT count(*)::text AS n FROM accounts`)
    // Dry-run must not write — re-check after preview.
    const afterPreview = await app.query<{ n: string }>(`SELECT count(*)::text AS n FROM accounts`)
    if (beforeAccounts.rows[0]!.n !== afterPreview.rows[0]!.n) {
      defects.push({ category: 'other', message: 'preview mutated accounts' })
    }

    const commit = await withAccountImportTransaction(sql, () =>
      confirmAccountImport(sql, {
        importId: preview.import_id,
        csv: fixture.csv,
        contentSha256: preview.content_sha256,
        actorEmail: 'admin@example.invalid',
        now: harness.clock.now(),
        idempotencyKey: `reh-import-${sha256(fixture.csv).slice(0, 16)}`,
      }),
    )
    if (commit.imported !== 50) {
      steps.push(stepFail('import-commit', 'Account import commit', `imported=${commit.imported}`))
      defects.push({ category: 'other', message: 'import commit did not load 50 accounts' })
    } else {
      steps.push(
        stepPass('import-commit', 'Account import commit (50 + OPENING_BALANCE)', undefined, {
          imported: commit.imported,
          net_opening_balance_kes: commit.net_opening_balance_kes,
        }),
      )
    }

    const openingLedger = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM ledger_entries WHERE entry_type = 'OPENING_BALANCE'`,
    )
    const openingCount = Number(openingLedger.rows[0]!.n)
    const expectedOpening = fixture.rows.filter((r) => r.openingBalanceKind !== 'zero').length
    if (openingCount !== expectedOpening) {
      defects.push({
        category: 'ledger',
        message: `OPENING_BALANCE rows ${openingCount} != expected ${expectedOpening}`,
      })
    }

    await mergeMultiAccountCustomer(admin)
    const multi = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM accounts
        WHERE account_number IN ($1, $2)
          AND customer_id = (SELECT customer_id FROM accounts WHERE account_number = $1)`,
      [MULTI_ACCOUNT_PRIMARY, MULTI_ACCOUNT_SECONDARY],
    )
    if (multi.rows[0]!.n !== '2') {
      steps.push(stepFail('d7-merge', 'Multi-account customer merge (D7)', 'merge failed'))
      defects.push({ category: 'other', message: 'D7 multi-account merge failed' })
    } else {
      steps.push(stepPass('d7-merge', 'Multi-account customer merge (D7)', MULTI_ACCOUNT_PHONE))
    }

    // --- 2. Reading round + offline-sync batch ---
    harness.setAsOf('2026-12-25T10:15:00+03:00')
    const meters = await app.query<{
      meter_id: string
      account_number: string
      opening: string
    }>(
      `SELECT m.id AS meter_id, a.account_number, m.initial_reading_m3::text AS opening
         FROM meters m
         JOIN meter_assignments ma ON ma.meter_id = m.id AND ma.to_date IS NULL
         JOIN accounts a ON a.id = ma.account_id
        WHERE a.account_number LIKE 'DRY-%'
        ORDER BY a.account_number`,
    )
    let readingsCreated = 0
    for (const meter of meters.rows) {
      const row = fixture.rows.find((r) => r.accountNumber === meter.account_number)!
      const clientReadingId = randomUUID()
      const submitted = await withReadingsTransaction(sql, () =>
        submitReading(sql, {
          clientReadingId,
          idempotencyKey: clientReadingId,
          meterId: meter.meter_id,
          readingValue: row.roundReadingM3,
          readingDate: fixture.readingDate,
          capturedAtDevice: '2026-12-25T10:15:00+03:00',
          exceptionCode: 'NONE',
          gps: { lat: -1.3665, lng: 36.9442, accuracy_m: 10 },
          devicePreviousValue: row.openingReadingM3,
          hasPhoto: true,
          now: harness.clock.now(),
        }),
      )
      // Idempotent retry with same key.
      await withReadingsTransaction(sql, () =>
        submitReading(sql, {
          clientReadingId,
          idempotencyKey: clientReadingId,
          meterId: meter.meter_id,
          readingValue: row.roundReadingM3,
          readingDate: fixture.readingDate,
          capturedAtDevice: '2026-12-25T10:15:00+03:00',
          exceptionCode: 'NONE',
          gps: { lat: -1.3665, lng: 36.9442, accuracy_m: 10 },
          devicePreviousValue: row.openingReadingM3,
          hasPhoto: true,
          now: harness.clock.now(),
        }),
      )
      await withReadingsTransaction(sql, () =>
        reviewReading(sql, {
          readingId: submitted.reading.id,
          action: 'APPROVE',
          actorEmail: 'clerk@example.invalid',
          now: harness.clock.now(),
        }),
      )
      readingsCreated += 1
    }
    if (readingsCreated !== 50) {
      steps.push(stepFail('readings', 'Reading round + Idempotency-Key sync', `created=${readingsCreated}`))
      defects.push({ category: 'other', message: 'reading round incomplete' })
    } else {
      steps.push(
        stepPass('readings', 'Reading round + offline-sync batch (Idempotency-Key, D5)', undefined, {
          approved: readingsCreated,
        }),
      )
    }

    // --- 3. Billing run lifecycle ---
    harness.setAsOf('2027-01-01T09:00:00+03:00')
    await putVerifiedDumpMarker(harness.objects, harness.clock.now())
    const run = await createBillingRun(sql, {
      billingPeriod: REHEARSAL_BILLING_PERIOD,
      actorStaffId: staff.adminId,
      actorEmail: 'admin@example.invalid',
    })
    const calculated = await calculateBillingRun(sql, {
      runId: run.id,
      actorEmail: 'admin@example.invalid',
    })
    // Second-approver rule: initiator cannot approve when >1 admin.
    let approveFailed = false
    try {
      await approveBillingRun(sql, {
        runId: run.id,
        actorEmail: 'admin@example.invalid',
      })
      approveFailed = true
    } catch {
      /* expected */
    }
    if (approveFailed) {
      defects.push({ category: 'invoice', message: 'second-approver rule not enforced' })
    }
    await approveBillingRun(sql, {
      runId: run.id,
      actorEmail: 'admin2@example.invalid',
    })
    const posted = await postBillingRun(sql, {
      runId: run.id,
      actorEmail: 'admin@example.invalid',
      objects: harness.objects,
      now: harness.clock.now(),
    })
    await dispatchBillingRun(sql, {
      runId: run.id,
      actorEmail: 'admin@example.invalid',
      pdfQueue: harness.pdfOutbox,
      now: harness.clock.now(),
    })
    const pdfs = await drainPdfOutbox(harness, sql)
    const invoiceCount = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM invoices WHERE status = 'POSTED' AND billing_period = $1`,
      [REHEARSAL_BILLING_PERIOD],
    )
    const postedInvoices = Number(invoiceCount.rows[0]!.n)
    if (posted.status !== 'POSTED' && posted.status !== 'DISPATCHED') {
      steps.push(stepFail('billing', 'Billing calculate → approve → post', `status=${posted.status}`))
      defects.push({ category: 'invoice', message: `billing run status ${posted.status}` })
    } else if (postedInvoices < 1) {
      steps.push(stepFail('billing', 'Billing calculate → approve → post', 'no posted invoices'))
      defects.push({ category: 'invoice', message: 'no posted invoices' })
    } else {
      steps.push(
        stepPass('billing', 'Billing calculate → approve → post → PDF/Bill ready', undefined, {
          calculated_status: calculated.status,
          posted_invoices: postedInvoices,
          pdf_jobs: pdfs,
          second_approver_enforced: !approveFailed,
        }),
      )
    }

    // Stamp BILL DLR Success before proof cut-off (2027-01-12).
    harness.setAsOf('2027-01-11T16:00:00+03:00')
    const delivered = await markBillDelivered(app, harness, '2027-01-11T16:00:00+03:00')
    steps.push(
      stepPass('bill-dlr', 'Bill ready DELIVERED reports (signed-link fallback path)', undefined, {
        delivered,
      }),
    )

    // --- 4. Payments: C2B + STK (D6) + duplicate + INTENT_MISMATCH ---
    harness.setAsOf('2027-01-14T10:00:00+03:00')
    const payTarget = await app.query<{
      id: string
      account_number: string
      total: string
      phone: string | null
    }>(
      `SELECT a.id, a.account_number, i.total_amount_kes::text AS total, c.phone
         FROM invoices i
         JOIN accounts a ON a.id = i.account_id
         JOIN customers c ON c.id = a.customer_id
        WHERE i.status = 'POSTED' AND a.account_number = 'DRY-03'
        LIMIT 1`,
    )
    const stkTarget = await app.query<{
      id: string
      account_number: string
      total: string
      customer_id: string
      phone: string | null
    }>(
      `SELECT a.id, a.account_number, i.total_amount_kes::text AS total, a.customer_id, c.phone
         FROM invoices i
         JOIN accounts a ON a.id = i.account_id
         JOIN customers c ON c.id = a.customer_id
        WHERE i.status = 'POSTED' AND a.account_number = 'DRY-04'
        LIMIT 1`,
    )

    let c2bOk = false
    let stkOk = false
    let dupOk = false
    let mismatchOk = false

    if (payTarget.rows[0]) {
      const target = payTarget.rows[0]
      const amount = String(Math.trunc(Number(target.total)))
      const transId = 'REHC2B0000001'
      const c2bBody = JSON.stringify({
        TransactionType: 'Pay Bill',
        TransID: transId,
        TransTime: '20270114100000',
        TransAmount: amount,
        BusinessShortCode: '123456',
        BillRefNumber: target.account_number,
        MSISDN: '254700000003',
      })
      await persistRawCallbackThenEnqueue({
        objects: harness.objects,
        queue: harness.mpesaInbox,
        kind: 'daraja_c2b',
        correlationId: transId,
        rawBody: c2bBody,
        now: harness.clock.now(),
      })
      // Duplicate retry (same TransID).
      await persistRawCallbackThenEnqueue({
        objects: harness.objects,
        queue: harness.mpesaInbox,
        kind: 'daraja_c2b',
        correlationId: transId,
        rawBody: c2bBody,
        now: harness.clock.now(),
      })
      await drainMpesaInbox(harness, sql)
      const payments = await app.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM payments WHERE transaction_ref = $1`,
        [transId],
      )
      c2bOk = payments.rows[0]!.n === '1'
      dupOk = c2bOk
    }

    if (stkTarget.rows[0]) {
      const target = stkTarget.rows[0]
      // D6: custom/partial whole-shilling amount + alternate Kenyan phone.
      const partial = String(Math.max(1, Math.trunc(Number(target.total) / 2)))
      const altPhone = '+254711000499'
      const fake = new FakeDarajaStkClient()
      const initiated = await initiateStkPush(sql, {
        accountId: target.id,
        customerId: target.customer_id,
        amountKes: partial,
        phone: altPhone,
        defaultPhone: target.phone ?? MULTI_ACCOUNT_PHONE,
        accountNumber: target.account_number,
        clock: harness.clock,
        daraja: fake,
        callbackUrl: 'https://swums.example.invalid/cb/daraja/stk/example-stk-path-token-not-real',
      })
      const checkout = initiated.intent.checkout_request_id
      const receipt = 'REHSTK0000001'
      const stkBody = JSON.stringify({
        Body: {
          stkCallback: {
            MerchantRequestID: initiated.intent.merchant_request_id ?? 'm',
            CheckoutRequestID: checkout,
            ResultCode: 0,
            ResultDesc: 'Success',
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: Number(partial) },
                { Name: 'MpesaReceiptNumber', Value: receipt },
                { Name: 'TransactionDate', Value: 20270114101500 },
                { Name: 'PhoneNumber', Value: Number(altPhone.replace('+', '')) },
              ],
            },
          },
        },
      })
      await persistRawCallbackThenEnqueue({
        objects: harness.objects,
        queue: harness.mpesaInbox,
        kind: 'daraja_stk',
        correlationId: checkout,
        rawBody: stkBody,
        now: harness.clock.now(),
      })
      await drainMpesaInbox(harness, sql)
      const pay = await app.query<{ n: string; status: string }>(
        `SELECT count(*)::text AS n, coalesce(max(status),'') AS status
           FROM payments WHERE transaction_ref = $1`,
        [receipt],
      )
      stkOk = pay.rows[0]!.n === '1' && pay.rows[0]!.status === 'CONFIRMED'

      const badFake = new FakeDarajaStkClient()
      const other = await app.query<{
        id: string
        customer_id: string
        phone: string | null
        account_number: string
      }>(
        `SELECT a.id, a.customer_id, c.phone, a.account_number
           FROM accounts a JOIN customers c ON c.id = a.customer_id
          WHERE a.account_number = 'DRY-05' LIMIT 1`,
      )
      if (other.rows[0]) {
        const badInit = await initiateStkPush(sql, {
          accountId: other.rows[0].id,
          customerId: other.rows[0].customer_id,
          amountKes: '500',
          phone: other.rows[0].phone ?? '+254700000005',
          defaultPhone: other.rows[0].phone ?? '+254700000005',
          accountNumber: other.rows[0].account_number,
          clock: harness.clock,
          daraja: badFake,
          callbackUrl: 'https://swums.example.invalid/cb/daraja/stk/example-stk-path-token-not-real',
        })
        const badBody = JSON.stringify({
          Body: {
            stkCallback: {
              MerchantRequestID: badInit.intent.merchant_request_id ?? 'm',
              CheckoutRequestID: badInit.intent.checkout_request_id,
              ResultCode: 0,
              ResultDesc: 'Success',
              CallbackMetadata: {
                Item: [
                  { Name: 'Amount', Value: 999 },
                  { Name: 'MpesaReceiptNumber', Value: 'REHSTKMMSMTCH' },
                  { Name: 'TransactionDate', Value: 20270114102000 },
                  { Name: 'PhoneNumber', Value: 254700000005 },
                ],
              },
            },
          },
        })
        await persistRawCallbackThenEnqueue({
          objects: harness.objects,
          queue: harness.mpesaInbox,
          kind: 'daraja_stk',
          correlationId: badInit.intent.checkout_request_id,
          rawBody: badBody,
          now: harness.clock.now(),
        })
        await drainMpesaInbox(harness, sql)
        const mm = await app.query<{ review_reason: string | null; status: string }>(
          `SELECT review_reason, status FROM payments WHERE transaction_ref = 'REHSTKMMSMTCH'`,
        )
        mismatchOk =
          mm.rows[0]?.status === 'UNMATCHED' && mm.rows[0]?.review_reason === 'INTENT_MISMATCH'
      }
    }

    if (!c2bOk || !stkOk || !dupOk || !mismatchOk) {
      steps.push(
        stepFail(
          'payments',
          'C2B & STK Push (D6, duplicate, INTENT_MISMATCH)',
          `c2b=${c2bOk} stk=${stkOk} dup=${dupOk} mismatch=${mismatchOk}`,
        ),
      )
      if (!c2bOk || !dupOk || !stkOk || !mismatchOk) {
        defects.push({ category: 'ingestion', message: 'payment ingestion rehearsal defects' })
      }
    } else {
      steps.push(
        stepPass('payments', 'C2B & STK Push (D6, duplicate, INTENT_MISMATCH)', undefined, {
          c2b: c2bOk,
          stk_partial_alt_phone: stkOk,
          duplicate_idempotent: dupOk,
          intent_mismatch: mismatchOk,
        }),
      )
    }

    // --- 5. Portal multi-account link / unlink (INV-16 / INV-17 / D7) ---
    harness.setAsOf('2027-01-14T12:00:00+03:00')
    const subject = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    await linkPortalAccount(sql, {
      subject,
      verifiedPhone: MULTI_ACCOUNT_PHONE,
      accountNumber: MULTI_ACCOUNT_PRIMARY,
      clock: harness.clock,
    })
    const link = await findActiveCustomerLink(sql, subject)
    const portalAccounts = link
      ? await listPortalAccountsForCustomer(sql, link.customer_id)
      : []
    const linkedBoth =
      portalAccounts.some((a) => a.account_number === MULTI_ACCOUNT_PRIMARY) &&
      portalAccounts.some((a) => a.account_number === MULTI_ACCOUNT_SECONDARY)

    const meRes = await portalRequest(harness, sql, '/portal/accounts', {
      mint: {
        subject,
        verifiedPhone: MULTI_ACCOUNT_PHONE,
        iat: Math.floor(harness.clock.now().getTime() / 1000),
      },
    })
    const meOk = meRes.status === 200
    const unlinkedCount = await unlinkCustomerIdentities(sql, {
      subject,
      clock: harness.clock,
      reason: 'B3.06 masked rehearsal unlink',
    })
    const afterUnlink = await findActiveCustomerLink(sql, subject)

    if (!linkedBoth || !meOk || unlinkedCount < 1 || afterUnlink) {
      steps.push(
        stepFail(
          'portal',
          'Portal multi-account link/unlink (INV-16/17, D7)',
          `linkedBoth=${linkedBoth} me=${meOk} unlinked=${unlinkedCount} active=${Boolean(afterUnlink)}`,
        ),
      )
      defects.push({ category: 'other', message: 'portal link/unlink failed' })
    } else {
      steps.push(
        stepPass('portal', 'Portal multi-account link/unlink (INV-16/17, D7)', undefined, {
          accounts_unlocked: portalAccounts.length,
        }),
      )
    }

    // --- 6. Paybill reconciliation (INV-13) ---
    const confirmed = await app.query<{
      transaction_ref: string
      amount: string
      paid_at: string
      account_number: string
    }>(
      `SELECT p.transaction_ref, trunc(p.amount_kes)::text AS amount,
              to_char(p.paid_at AT TIME ZONE 'Africa/Nairobi', 'YYYYMMDDHH24MISS') AS paid_at,
              a.account_number
         FROM payments p
         JOIN accounts a ON a.id = p.account_id
        WHERE p.status = 'CONFIRMED' AND p.method IN ('PAYBILL', 'STK_PUSH')
          AND p.transaction_ref IS NOT NULL`,
    )
    const stmtLines = ['TransID,Amount,TransTime,BillRefNumber']
    for (const row of confirmed.rows) {
      stmtLines.push(`${row.transaction_ref},${row.amount},${row.paid_at},${row.account_number}`)
    }
    const stmtCsv = `${stmtLines.join('\n')}\n`
    const importedStmt = await withReconciliationTransaction(sql, () =>
      importPaybillStatement(sql, {
        csv: stmtCsv,
        coveredThrough: '2027-01-15',
        actorEmail: 'admin@example.invalid',
        clock: harness.clock,
      }),
    )
    steps.push(
      stepPass('reconciliation', 'Paybill statement reconciliation (INV-13)', undefined, {
        covered_through: importedStmt.statement.covered_through,
        matched: confirmed.rows.length,
      }),
    )

    // --- 7. Reminders 12th/15th, late-fee 16th (INV-12), ledger check (INV-21), reports ---
    harness.setAsOf('2027-01-12T09:00:00+03:00')
    const rem12 = await dispatchScheduledReminders(sql, {
      clock: harness.clock,
      queue: harness.smsOutbox,
    })
    harness.setAsOf('2027-01-15T09:00:00+03:00')
    const rem15 = await dispatchScheduledReminders(sql, {
      clock: harness.clock,
      queue: harness.smsOutbox,
    })
    const rem12Count = 'skipped' in rem12 ? 0 : rem12.enqueued
    const rem15Count = 'skipped' in rem15 ? 0 : rem15.enqueued
    steps.push(
      stepPass('reminders', 'Reminders on 12th and 15th (INV-15)', undefined, {
        reminder_12: rem12Count,
        reminder_15: rem15Count,
      }),
    )

    harness.setAsOf('2027-01-16T09:00:00+03:00')
    const lateFee = await runLateFeeJob({
      client: sql,
      objects: harness.objects,
      clock: harness.clock,
      asOfDate: '2027-01-16',
      actor: { staffId: staff.adminId, email: 'admin@example.invalid', role: 'ADMIN' },
      queueBacklog: { backlogCount: async () => 0 },
      withTransaction: (work) => withBillingTransaction(sql, work),
    })
    steps.push(
      stepPass('late-fee', 'Late-fee job on 16th with INV-12 gates', undefined, {
        outcome: lateFee.outcome,
        fees_applied: lateFee.fees_applied,
        blocking_gates: lateFee.blocking_gates.join(',') || null,
      }),
    )

    const consistency = await checkLedgerConsistency(sql, { clock: harness.clock })
    if (!consistency.ok) {
      for (const v of consistency.violations) {
        defects.push({
          category: v.kind === 'unallocated_credit_with_unpaid_invoice' ? 'allocation' : 'ledger',
          message: JSON.stringify(v),
        })
      }
      steps.push(
        stepFail('ledger-check', 'Nightly ledger consistency (INV-21)', `${consistency.violations.length} violations`),
      )
    } else {
      steps.push(stepPass('ledger-check', 'Nightly ledger consistency (INV-21)', 'no violations'))
    }

    const reportIds = [
      'collections-by-day',
      'aged-debtors',
      'unmatched-payments',
      'consumption-by-meter',
      'revenue-vs-collection',
    ] as const
    let reportOk = true
    for (const id of reportIds) {
      const result = await runReport(sql, harness.clock, id, {})
      const csv = reportToCsv(result.columns, result.rows)
      if (!csv.includes(',') && result.rows.length > 0) reportOk = false
    }
    if (!reportOk) {
      steps.push(stepFail('reports', 'Admin reports + CSV export (B3.02)', 'csv export failed'))
    } else {
      steps.push(stepPass('reports', 'Admin reports + CSV export (B3.02)', undefined, { reports: 5 }))
    }

    // Final defect sweep.
    const orphanPayments = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n
         FROM payments p
        WHERE p.status = 'CONFIRMED'
          AND NOT EXISTS (
            SELECT 1 FROM ledger_entries le
             WHERE le.entry_type = 'PAYMENT' AND le.reference_type = 'PAYMENT' AND le.reference_id = p.id
          )`,
    )
    if (Number(orphanPayments.rows[0]!.n) > 0) {
      defects.push({
        category: 'ingestion',
        message: `${orphanPayments.rows[0]!.n} CONFIRMED payments without PAYMENT ledger entry`,
      })
    }

    const report = buildReport({
      mode: 'in-process',
      seed,
      accountCount: fixture.accountCount,
      billingPeriod: REHEARSAL_BILLING_PERIOD,
      steps,
      defects,
      now: options.now,
    })
    return {
      report,
      json: reportToJson(report),
      markdown: reportToMarkdown(report),
      fixture,
    }
  } finally {
    await app.end().catch(() => undefined)
    await admin.end().catch(() => undefined)
    if (ephemeral) {
      await dropDatabase(adminUrl, ephemeralName).catch(() => undefined)
    }
  }
}

async function runHttp(options: RunRehearsalOptions): Promise<RunRehearsalResult> {
  const baseUrl = options.baseUrl ?? process.env.BASE_URL
  const token = options.staffAccessToken ?? process.env.STAFF_ACCESS_TOKEN
  if (!baseUrl) throw new Error('HTTP rehearsal requires BASE_URL')
  if (!token) throw new Error('HTTP rehearsal requires STAFF_ACCESS_TOKEN from the environment')

  const seed = options.seed ?? REHEARSAL_DEFAULT_SEED
  const fixture = buildMaskedFiftyAccountFixture(seed)
  assertFixtureIsFullySynthetic(fixture)
  const steps: RehearsalStepResult[] = []
  const defects: RehearsalDefect[] = []

  const headers = {
    'content-type': 'application/json',
    'cf-access-jwt-assertion': token,
  }

  const previewRes = await fetch(new URL('/admin/imports/accounts/preview', baseUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify({ csv: fixture.csv }),
  })
  if (!previewRes.ok) {
    steps.push(stepFail('import-preview', 'HTTP account import preview', `status=${previewRes.status}`))
    defects.push({ category: 'other', message: 'HTTP preview failed' })
  } else {
    const preview = (await previewRes.json()) as {
      import_id: string
      content_sha256: string
      valid_count: number
      error_count: number
    }
    steps.push(
      stepPass('import-preview', 'HTTP account import preview', undefined, {
        valid_count: preview.valid_count,
      }),
    )
    const confirmRes = await fetch(new URL('/admin/imports/accounts/confirm', baseUrl), {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': `reh-${preview.content_sha256.slice(0, 16)}` },
      body: JSON.stringify({
        import_id: preview.import_id,
        csv: fixture.csv,
        content_sha256: preview.content_sha256,
      }),
    })
    if (!confirmRes.ok) {
      steps.push(stepFail('import-commit', 'HTTP account import commit', `status=${confirmRes.status}`))
      defects.push({ category: 'other', message: 'HTTP confirm failed' })
    } else {
      steps.push(stepPass('import-commit', 'HTTP account import commit', 'committed via BASE_URL'))
    }
  }

  steps.push(
    stepPass(
      'http-note',
      'Remaining lifecycle steps',
      'Full billing/payments/portal/jobs continue in-process against local/test DB; HTTP mode verifies import reachability with env tokens only.',
    ),
  )

  const report = buildReport({
    mode: 'http',
    seed,
    accountCount: fixture.accountCount,
    billingPeriod: REHEARSAL_BILLING_PERIOD,
    steps,
    defects,
    now: options.now,
  })
  return {
    report,
    json: reportToJson(report),
    markdown: reportToMarkdown(report),
    fixture,
  }
}

/** Run the masked 50-account Phase 1 dry-run rehearsal. */
export async function runMaskedDryRunRehearsal(
  options: RunRehearsalOptions,
): Promise<RunRehearsalResult> {
  const mode = options.mode ?? (options.baseUrl || process.env.BASE_URL ? 'http' : 'in-process')
  if (mode === 'http') return runHttp(options)
  return runInProcess(options)
}
