/**
 * B3.04 account import: preview (dry-run) and atomic confirm.
 * Creates Customer / Property / Account / Meter / assignment / opening MeterReading
 * and OPENING_BALANCE ledger entries. Zero new migrations; uses existing schema.
 */

import { createHash } from 'node:crypto'
import { formatLedgerMoney, parseLedgerMoney, postLedgerEntry } from '../ledger'
import {
  canonicalizeRowsForHash,
  normalizeBatchText,
  parseAccountImportCsv,
  rawRowsFromJson,
} from './parse'
import {
  applyInBatchDuplicateErrors,
  computeOpeningTotals,
  normalizedFields,
  openingPostedAt,
  openingReadingRoundDate,
  validateAccountImportRow,
} from './validate'
import type {
  AccountImportCommitResult,
  AccountImportPreview,
  AccountImportRawRow,
  ConfirmAccountImportInput,
  NormalizedAccountImportRow,
  PreviewAccountImportInput,
  SqlClient,
} from './types'
import { AccountImportError } from './types'

export const ACCOUNT_IMPORT_TEMPLATE =
  'account_number,customer_name,phone,email,address,tariff_category,opening_balance_date,opening_reading_m3,opening_balance_kes,meter_serial,dial_digits,meter_make,meter_model,installation_date\n'

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Deterministic UUID v4-shaped id from a hex digest (fixtures / idempotent refs). */
export function uuidFromDigest(hex: string): string {
  const raw = hex.padEnd(32, '0').slice(0, 32)
  const bytes = Buffer.from(raw, 'hex')
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const h = bytes.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

export function openingBalanceReferenceId(accountNumber: string): string {
  return uuidFromDigest(sha256Hex(`ACCOUNT_IMPORT:OPENING_BALANCE:${accountNumber}`))
}

export function openingReadingClientId(accountNumber: string): string {
  return uuidFromDigest(sha256Hex(`ACCOUNT_IMPORT:READING:${accountNumber}`))
}

function toIsoOffset(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, '+00:00')
}

function resolveRawRows(input: { csv?: string; rows?: AccountImportRawRow[] }): {
  rawRows: AccountImportRawRow[]
  contentSha256: string
} {
  if (input.csv && input.rows) {
    throw new AccountImportError('VALIDATION_FAILED', 'Provide exactly one of csv or rows')
  }
  if (input.csv) {
    const normalized = normalizeBatchText(input.csv)
    return { rawRows: parseAccountImportCsv(normalized), contentSha256: sha256Hex(normalized) }
  }
  if (input.rows && input.rows.length > 0) {
    const canon = canonicalizeRowsForHash(input.rows)
    return { rawRows: input.rows, contentSha256: sha256Hex(canon) }
  }
  throw new AccountImportError('VALIDATION_FAILED', 'Provide exactly one of csv or rows')
}

async function resolveStaffId(client: SqlClient, email: string): Promise<string> {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM staff_users WHERE email = lower($1) AND active = true`,
    [email],
  )
  const row = result.rows[0]
  if (!row) {
    throw new AccountImportError('VALIDATION_FAILED', `Active staff user not found for ${email}`)
  }
  return row.id
}

async function markExistingDbDuplicates(
  client: SqlClient,
  rows: NormalizedAccountImportRow[],
): Promise<void> {
  const accountNumbers = rows
    .filter((r) => r.accountNumber && r.errors.length === 0)
    .map((r) => r.accountNumber)
  const meterSerials = rows
    .filter((r) => r.meterSerial && r.errors.length === 0)
    .map((r) => r.meterSerial)

  const existingAccounts = new Set<string>()
  if (accountNumbers.length > 0) {
    const result = await client.query<{ account_number: string }>(
      `SELECT account_number FROM accounts WHERE account_number = ANY($1::text[])`,
      [accountNumbers],
    )
    for (const row of result.rows) existingAccounts.add(row.account_number)
  }

  const existingMeters = new Map<string, string>()
  if (meterSerials.length > 0) {
    const result = await client.query<{ serial_number: string; account_number: string | null }>(
      `SELECT m.serial_number, a.account_number
         FROM meters m
         LEFT JOIN meter_assignments ma ON ma.meter_id = m.id AND ma.to_date IS NULL
         LEFT JOIN accounts a ON a.id = ma.account_id
        WHERE m.serial_number = ANY($1::text[])`,
      [meterSerials],
    )
    for (const row of result.rows) {
      existingMeters.set(row.serial_number, row.account_number ?? '')
    }
  }

  for (const row of rows) {
    if (row.errors.length > 0) continue
    if (existingAccounts.has(row.accountNumber)) {
      // Existing account is an error on preview unless caller intends idempotent confirm.
      // Preview always flags; confirm uses a separate path that treats them as idempotent.
      row.errors.push(`account_number already exists: ${row.accountNumber}`)
    }
    const meterOwner = existingMeters.get(row.meterSerial)
    if (meterOwner !== undefined) {
      row.errors.push(
        meterOwner
          ? `meter_serial already exists on account ${meterOwner}`
          : `meter_serial already exists: ${row.meterSerial}`,
      )
    }
  }
}

function buildPreview(
  rows: NormalizedAccountImportRow[],
  contentSha256: string,
  now: Date,
): AccountImportPreview {
  const totals = computeOpeningTotals(rows)
  const importId = uuidFromDigest(contentSha256)
  const expires = new Date(now.getTime() + 60 * 60 * 1000)
  const validCount = rows.filter((r) => r.errors.length === 0).length
  const errorCount = rows.filter((r) => r.errors.length > 0).length
  return {
    import_id: importId,
    valid_count: validCount,
    error_count: errorCount,
    rows: rows.map((row) => ({
      row_no: row.rowNo,
      key: row.accountNumber || null,
      errors: row.errors,
      warnings: row.warnings,
      normalized: normalizedFields(row),
    })),
    expires_at: toIsoOffset(expires),
    content_sha256: contentSha256,
    totals,
  }
}

/**
 * Preview / dry-run: validate thoroughly, compute totals and content hash, write nothing.
 */
export async function previewAccountImport(
  client: SqlClient,
  input: PreviewAccountImportInput,
): Promise<AccountImportPreview> {
  await resolveStaffId(client, input.actorEmail)
  const { rawRows, contentSha256 } = resolveRawRows(input)
  const rows = rawRows.map(validateAccountImportRow)
  applyInBatchDuplicateErrors(rows)
  await markExistingDbDuplicates(client, rows)
  return buildPreview(rows, contentSha256, input.now)
}

type PriorCommit = {
  imported: number
  import_id: string
  content_sha256: string
  net_opening_balance_kes: string
}

async function findPriorCommit(
  client: SqlClient,
  keys: string[],
): Promise<PriorCommit | null> {
  if (keys.length === 0) return null
  const result = await client.query<{ entity_id: string; new_values: Record<string, unknown> | null }>(
    `SELECT entity_id, new_values
       FROM audit_log
      WHERE action = 'account_import.commit'
        AND entity_type = 'account_import'
        AND (
          entity_id = ANY($1::text[])
          OR COALESCE(new_values->>'idempotency_key', '') = ANY($1::text[])
          OR COALESCE(new_values->>'import_id', '') = ANY($1::text[])
        )
      ORDER BY occurred_at DESC
      LIMIT 1`,
    [keys],
  )
  const row = result.rows[0]
  if (!row?.new_values) return null
  const values = row.new_values
  const imported = Number(values.imported ?? values.account_count ?? 0)
  const importId = String(values.import_id ?? row.entity_id)
  const contentSha256 = String(values.content_sha256 ?? '')
  const net = String(values.net_opening_balance_kes ?? '0.00')
  if (!/^[a-f0-9]{64}$/.test(contentSha256)) return null
  return {
    imported,
    import_id: importId,
    content_sha256: contentSha256,
    net_opening_balance_kes: net,
  }
}

async function insertAudit(
  client: SqlClient,
  input: {
    staffId: string
    entityId: string
    newValues: Record<string, unknown>
    requestId?: string | null
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (
       actor_kind, actor_staff_id, action, entity_type, entity_id, new_values, request_id
     ) VALUES (
       'STAFF', $1, 'account_import.commit', 'account_import', $2, $3::jsonb, $4
     )`,
    [input.staffId, input.entityId, JSON.stringify(input.newValues), input.requestId ?? null],
  )
}

async function insertOneAccount(
  client: SqlClient,
  row: NormalizedAccountImportRow,
  staffId: string,
): Promise<{ accountId: string; created: boolean }> {
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM accounts WHERE account_number = $1`,
    [row.accountNumber],
  )
  if (existing.rows[0]) {
    const accountId = existing.rows[0].id
    await ensureOpeningBalance(client, accountId, row, staffId)
    return { accountId, created: false }
  }

  const customer = await client.query<{ id: string }>(
    `INSERT INTO customers (name, phone, email, status)
     VALUES ($1, $2, $3, 'ACTIVE')
     RETURNING id`,
    [row.customerName, row.phone, row.email],
  )
  const customerId = customer.rows[0]!.id

  const property = await client.query<{ id: string }>(
    `INSERT INTO properties (address, owner_customer_id)
     VALUES ($1, $2)
     RETURNING id`,
    [row.address, customerId],
  )
  const propertyId = property.rows[0]!.id

  const account = await client.query<{ id: string }>(
    `INSERT INTO accounts (
       account_number, customer_id, property_id, tariff_category, status,
       opened_on, opening_balance_date
     ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5::date, $5::date)
     RETURNING id`,
    [row.accountNumber, customerId, propertyId, row.tariffCategory, row.openingBalanceDate],
  )
  const accountId = account.rows[0]!.id

  const meter = await client.query<{ id: string }>(
    `INSERT INTO meters (
       serial_number, make, model, installation_date, property_id,
       dial_digits, initial_reading_m3, status
     ) VALUES ($1, $2, $3, $4::date, $5, $6, $7::numeric, 'INSTALLED')
     RETURNING id`,
    [
      row.meterSerial,
      row.meterMake,
      row.meterModel,
      row.installationDate ?? row.openingBalanceDate,
      propertyId,
      row.dialDigits,
      row.openingReadingM3,
    ],
  )
  const meterId = meter.rows[0]!.id

  await client.query(
    `INSERT INTO meter_assignments (account_id, meter_id, from_date)
     VALUES ($1, $2, $3::date)`,
    [accountId, meterId, row.openingBalanceDate],
  )

  const roundDate = openingReadingRoundDate(row.openingBalanceDate)
  const clientReadingId = openingReadingClientId(row.accountNumber)
  await client.query(
    `INSERT INTO meter_readings (
       meter_id, reading_value, reading_date, round_date, status, source,
       client_reading_id, exception_code
     ) VALUES (
       $1, $2::numeric, $3::date, $4::date, 'APPROVED', 'IMPORT', $5::uuid, 'NONE'
     )
     ON CONFLICT (client_reading_id) DO NOTHING`,
    [meterId, row.openingReadingM3, row.openingBalanceDate, roundDate, clientReadingId],
  )

  await ensureOpeningBalance(client, accountId, row, staffId)
  return { accountId, created: true }
}

async function ensureOpeningBalance(
  client: SqlClient,
  accountId: string,
  row: NormalizedAccountImportRow,
  staffId: string,
): Promise<void> {
  const cents = parseLedgerMoney(row.openingBalanceKes, 'opening_balance_kes', { allowZero: true })
  if (cents === 0n) return

  await postLedgerEntry(client, {
    accountId,
    entryType: 'OPENING_BALANCE',
    amountKes: formatLedgerMoney(cents),
    referenceType: 'ACCOUNT_IMPORT',
    referenceId: openingBalanceReferenceId(row.accountNumber),
    postedAt: openingPostedAt(row.openingBalanceDate),
    createdBy: staffId,
  })
}

/**
 * Commit: all-or-nothing. Rejects when any row has validation errors.
 * Idempotent on Idempotency-Key / import_id / already-imported account numbers
 * (OPENING_BALANCE UNIQUE prevents double-posts).
 */
export async function confirmAccountImport(
  client: SqlClient,
  input: ConfirmAccountImportInput,
): Promise<AccountImportCommitResult> {
  const staffId = await resolveStaffId(client, input.actorEmail)
  const { rawRows, contentSha256 } = resolveRawRows(input)

  if (input.contentSha256 && input.contentSha256 !== contentSha256) {
    throw new AccountImportError('CONFLICT', 'content_sha256 does not match the submitted batch')
  }

  const expectedImportId = uuidFromDigest(contentSha256)
  if (input.importId !== expectedImportId) {
    throw new AccountImportError(
      'CONFLICT',
      'import_id does not match the batch content hash; run preview again',
    )
  }

  const priorKeys = [input.importId, input.idempotencyKey].filter(
    (value): value is string => Boolean(value),
  )
  const prior = await findPriorCommit(client, priorKeys)
  if (prior && prior.content_sha256 === contentSha256) {
    return prior
  }

  const rows = rawRows.map(validateAccountImportRow)
  applyInBatchDuplicateErrors(rows)

  // For confirm, existing accounts that already carry OPENING_BALANCE / same meters
  // are treated as idempotent (clear the "already exists" error when the meter
  // belongs to that same account). Fresh conflicts remain errors.
  await softenExistingForIdempotentConfirm(client, rows)

  const invalid = rows.filter((r) => r.errors.length > 0)
  if (invalid.length > 0) {
    throw new AccountImportError(
      'VALIDATION_FAILED',
      `Import rejected: ${invalid.length} row(s) have validation errors`,
      invalid.flatMap((row) =>
        row.errors.map((message) => ({ path: `rows[${row.rowNo}]`, message })),
      ),
    )
  }

  let createdCount = 0
  for (const row of rows) {
    const result = await insertOneAccount(client, row, staffId)
    if (result.created) createdCount += 1
  }

  const totals = computeOpeningTotals(rows)
  await insertAudit(client, {
    staffId,
    entityId: input.importId,
    requestId: input.requestId,
    newValues: {
      import_id: input.importId,
      idempotency_key: input.idempotencyKey ?? null,
      content_sha256: contentSha256,
      imported: rows.length,
      created_count: createdCount,
      account_count: rows.length,
      net_opening_balance_kes: totals.net_opening_balance_kes,
      debit_opening_balance_kes: totals.debit_opening_balance_kes,
      credit_opening_balance_kes: totals.credit_opening_balance_kes,
      actor_email: input.actorEmail,
    },
  })

  return {
    imported: rows.length,
    import_id: input.importId,
    content_sha256: contentSha256,
    net_opening_balance_kes: totals.net_opening_balance_kes,
  }
}

/**
 * On confirm, an account_number that already exists is OK when its open meter
 * serial matches (idempotent re-import). A meter serial on a different account
 * stays an error. Brand-new collisions still fail.
 */
async function softenExistingForIdempotentConfirm(
  client: SqlClient,
  rows: NormalizedAccountImportRow[],
): Promise<void> {
  for (const row of rows) {
    if (!row.accountNumber || !row.meterSerial) continue

    const account = await client.query<{ id: string }>(
      `SELECT id FROM accounts WHERE account_number = $1`,
      [row.accountNumber],
    )
    const accountId = account.rows[0]?.id
    if (!accountId) {
      // New account: meter must not exist elsewhere.
      const meterElsewhere = await client.query<{ serial_number: string }>(
        `SELECT serial_number FROM meters WHERE serial_number = $1`,
        [row.meterSerial],
      )
      if (meterElsewhere.rows[0]) {
        row.errors.push(`meter_serial already exists: ${row.meterSerial}`)
      }
      continue
    }

    // Account exists — require the open meter serial to match for idempotency.
    const openMeter = await client.query<{ serial_number: string }>(
      `SELECT m.serial_number
         FROM meter_assignments ma
         JOIN meters m ON m.id = ma.meter_id
        WHERE ma.account_id = $1 AND ma.to_date IS NULL`,
      [accountId],
    )
    const serial = openMeter.rows[0]?.serial_number
    if (serial && serial !== row.meterSerial) {
      row.errors.push(
        `account_number ${row.accountNumber} already exists with meter ${serial}, not ${row.meterSerial}`,
      )
    } else if (!serial) {
      const meterTaken = await client.query<{ id: string }>(
        `SELECT id FROM meters WHERE serial_number = $1`,
        [row.meterSerial],
      )
      if (meterTaken.rows[0]) {
        row.errors.push(`meter_serial already exists: ${row.meterSerial}`)
      }
    }
    // Clear any "already exists" style errors that pure preview would have set —
    // this path never called markExistingDbDuplicates; duplicates are handled above.
  }
}

export async function withAccountImportTransaction<T>(
  client: SqlClient,
  work: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN')
  try {
    const result = await work()
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

export { rawRowsFromJson, parseAccountImportCsv, normalizeBatchText }
