/**
 * Applies a Schema A dataset to Postgres. Idempotent: clears prior synthetic
 * seed rows (by fixed account_number / email / serial prefixes and fixed ids)
 * then inserts. Refuses production-like environments.
 */

import type pg from 'pg'
import { ACCOUNT_COUNT, type SchemaADataset } from './dataset'

export type SeedEnv = {
  ENVIRONMENT?: string
  NODE_ENV?: string
}

export type SeedApplyReport = {
  seed: number
  accounts: number
  customers: number
  meters: number
  readings: number
  tariffs: number
  staffUsers: number
  billingSettings: number
}

export function assertSeedEnvironmentAllowed(env: SeedEnv = process.env): void {
  const environment = (env.ENVIRONMENT ?? '').trim().toLowerCase()
  const nodeEnv = (env.NODE_ENV ?? '').trim().toLowerCase()
  if (environment === 'production' || nodeEnv === 'production') {
    throw new Error('db:seed refuses to run when ENVIRONMENT or NODE_ENV is production')
  }
}

export async function applySchemaADataset(
  client: pg.Client | pg.PoolClient,
  dataset: SchemaADataset,
  env: SeedEnv = process.env,
): Promise<SeedApplyReport> {
  assertSeedEnvironmentAllowed(env)

  await client.query('BEGIN')
  try {
    await clearSchemaASeed(client)
    await insertSchemaA(client, dataset)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }

  return {
    seed: dataset.seed,
    accounts: dataset.accounts.length,
    customers: dataset.customers.length,
    meters: dataset.meters.length,
    readings: dataset.meterReadings.length,
    tariffs: dataset.tariffs.length,
    staffUsers: dataset.staffUsers.length,
    billingSettings: dataset.billingSettings.length,
  }
}

/**
 * Removes only synthetic seed rows. Safe to re-run. Schema B tables (when present)
 * that reference these ids must be cleared by the Schema B seeder first.
 */
export async function clearSchemaASeed(client: pg.Client | pg.PoolClient): Promise<void> {
  // Order respects FKs. Prefer prefix match so re-seeds stay scoped to synthetic data.
  await client.query(`
    DELETE FROM meter_readings
     WHERE meter_id IN (SELECT id FROM meters WHERE serial_number LIKE 'SYN-MTR-%')
  `)
  await client.query(`
    DELETE FROM meter_assignments
     WHERE account_id IN (SELECT id FROM accounts WHERE account_number LIKE 'SYN-%')
        OR meter_id IN (SELECT id FROM meters WHERE serial_number LIKE 'SYN-MTR-%')
  `)
  await client.query(`DELETE FROM meters WHERE serial_number LIKE 'SYN-MTR-%'`)
  await client.query(`DELETE FROM accounts WHERE account_number LIKE 'SYN-%'`)
  await client.query(`DELETE FROM properties WHERE lr_number LIKE 'SYN/LR/%'`)
  await client.query(`DELETE FROM customers WHERE name LIKE 'Synthetic Resident %'`)

  // Published tariffs are immutable (tariffs_guard). Drop only leftover DRAFTs;
  // published GN 2703 rows are left in place and skipped on insert by id.
  await client.query(`
    DELETE FROM tariff_slabs
     WHERE tariff_id IN (
       SELECT id FROM tariffs
        WHERE source = 'GN 2703' AND name LIKE 'GN 2703%' AND status = 'DRAFT'
     )
  `)
  await client.query(`
    DELETE FROM tariffs
     WHERE source = 'GN 2703' AND name LIKE 'GN 2703%' AND status = 'DRAFT'
  `)

  await client.query(`
    DELETE FROM billing_settings
     WHERE effective_from = $1
       AND created_by IN (SELECT id FROM staff_users WHERE email LIKE '%@example.invalid')
  `, ['2026-12-01'])

  // Keep staff rows still referenced as tariffs.published_by (published tariffs are immutable).
  await client.query(`
    DELETE FROM staff_users
     WHERE email LIKE '%@example.invalid'
       AND id NOT IN (SELECT published_by FROM tariffs WHERE published_by IS NOT NULL)
  `)
}

async function insertSchemaA(client: pg.Client | pg.PoolClient, dataset: SchemaADataset): Promise<void> {
  for (const staff of dataset.staffUsers) {
    await client.query(
      `INSERT INTO staff_users (id, email, display_name, role, active)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE
         SET email = EXCLUDED.email,
             display_name = EXCLUDED.display_name,
             role = EXCLUDED.role,
             active = EXCLUDED.active`,
      [staff.id, staff.email, staff.displayName, staff.role, staff.active],
    )
  }

  for (const customer of dataset.customers) {
    await client.query(
      `INSERT INTO customers (id, name, phone, email, language, status)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [customer.id, customer.name, customer.phone, customer.email, customer.language, customer.status],
    )
  }

  for (const property of dataset.properties) {
    await client.query(
      `INSERT INTO properties (id, address, lr_number, latitude, longitude, owner_customer_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        property.id,
        property.address,
        property.lrNumber,
        property.latitude,
        property.longitude,
        property.ownerCustomerId,
      ],
    )
  }

  for (const account of dataset.accounts) {
    await client.query(
      `INSERT INTO accounts (
         id, account_number, customer_id, property_id, tariff_category,
         status, opened_on, opening_balance_date
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        account.id,
        account.accountNumber,
        account.customerId,
        account.propertyId,
        account.tariffCategory,
        account.status,
        account.openedOn,
        account.openingBalanceDate,
      ],
    )
  }

  for (const meter of dataset.meters) {
    await client.query(
      `INSERT INTO meters (
         id, serial_number, make, model, installation_date, property_id,
         dial_digits, initial_reading_m3, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        meter.id,
        meter.serialNumber,
        meter.make,
        meter.model,
        meter.installationDate,
        meter.propertyId,
        meter.dialDigits,
        meter.initialReadingM3,
        meter.status,
      ],
    )
  }

  for (const assignment of dataset.meterAssignments) {
    await client.query(
      `INSERT INTO meter_assignments (id, account_id, meter_id, from_date)
       VALUES ($1, $2, $3, $4)`,
      [assignment.id, assignment.accountId, assignment.meterId, assignment.fromDate],
    )
  }

  for (const reading of dataset.meterReadings) {
    await client.query(
      `INSERT INTO meter_readings (
         id, meter_id, reading_value, reading_date, round_date, status, source,
         client_reading_id, exception_code, gps_latitude, gps_longitude
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        reading.id,
        reading.meterId,
        reading.readingValue,
        reading.readingDate,
        reading.roundDate,
        reading.status,
        reading.source,
        reading.clientReadingId,
        reading.exceptionCode,
        reading.gpsLatitude,
        reading.gpsLongitude,
      ],
    )
  }

  const publisher = dataset.staffUsers.find((s) => s.role === 'ADMIN')
  for (const tariff of dataset.tariffs) {
    const existing = await client.query<{ status: string }>(
      `SELECT status FROM tariffs WHERE id = $1`,
      [tariff.id],
    )
    if (existing.rowCount && existing.rows[0]?.status === 'PUBLISHED') {
      continue
    }

    if (!existing.rowCount) {
      await client.query(
        `INSERT INTO tariffs (
           id, name, version, customer_category, effective_date, expiry_date,
           source, fixed_charge_kes, sewerage_percent, status, published_by, published_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'DRAFT', NULL, NULL)`,
        [
          tariff.id,
          tariff.name,
          tariff.version,
          tariff.customerCategory,
          tariff.effectiveDate,
          tariff.expiryDate,
          tariff.source,
          tariff.fixedChargeKes,
          tariff.seweragePercent,
        ],
      )
    }

    for (const slab of dataset.tariffSlabs.filter((row) => row.tariffId === tariff.id)) {
      await client.query(
        `INSERT INTO tariff_slabs (id, tariff_id, slab_no, upper_m3, rate_per_m3)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tariff_id, slab_no) DO NOTHING`,
        [slab.id, slab.tariffId, slab.slabNo, slab.upperM3, slab.ratePerM3],
      )
    }

    // Publish after slabs exist so tariffs_guard validates slab shape.
    await client.query(
      `UPDATE tariffs
          SET status = 'PUBLISHED',
              published_by = $2,
              published_at = timestamptz '2026-12-01 06:00:00+00'
        WHERE id = $1 AND status = 'DRAFT'`,
      [tariff.id, publisher?.id ?? null],
    )
  }

  for (const settings of dataset.billingSettings) {
    await client.query(
      `INSERT INTO billing_settings (
         id, effective_from, late_fee_kes, deposit_kes, reconnection_fee_kes,
         vat_enabled, vat_rate, due_day, proof_days_before_due, reminder_days,
         late_fee_day, late_fee_block_alert_days, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        settings.id,
        settings.effectiveFrom,
        settings.lateFeeKes,
        settings.depositKes,
        settings.reconnectionFeeKes,
        settings.vatEnabled,
        settings.vatRate,
        settings.dueDay,
        settings.proofDaysBeforeDue,
        settings.reminderDays,
        settings.lateFeeDay,
        settings.lateFeeBlockAlertDays,
        settings.createdBy,
      ],
    )
  }

  if (dataset.accounts.length !== ACCOUNT_COUNT) {
    throw new Error(`seed: expected ${ACCOUNT_COUNT} accounts, built ${dataset.accounts.length}`)
  }
}
