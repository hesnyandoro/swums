import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ACCOUNT_COUNT,
  DEFAULT_SEED,
  GN2703_DOMESTIC_SLABS,
  GN2703_WATER_CHARGE_GOLDEN,
  applySchemaADataset,
  assertSeedEnvironmentAllowed,
  buildSchemaADataset,
  uuidFromKey,
} from '../db/seed/index'
import { waterChargeKes, type TariffInput } from '../apps/api/src/modules/billing/index'
import { runMigrations, type SetName } from '../scripts/migration-runner'
import { fileURLToPath } from 'node:url'

const baseUrl = process.env.DATABASE_URL
const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
const localSets: SetName[] = ['bootstrap', 'migrations', 'grants']
const suffix = `${process.pid}_${Date.now()}`

function urlFor(database: string): string {
  const url = new URL(baseUrl ?? '')
  url.pathname = `/${database}`
  return url.toString()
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

describe('deterministic Schema A seed generator', () => {
  it('builds 50 accounts, 1 reader, tariffs, and billing settings for a fixed seed', () => {
    const dataset = buildSchemaADataset(DEFAULT_SEED)
    expect(dataset.accounts).toHaveLength(ACCOUNT_COUNT)
    expect(dataset.customers).toHaveLength(ACCOUNT_COUNT)
    expect(dataset.meters).toHaveLength(ACCOUNT_COUNT)
    expect(dataset.meterAssignments).toHaveLength(ACCOUNT_COUNT)
    expect(dataset.meterReadings.length).toBe(ACCOUNT_COUNT * 3)
    expect(dataset.staffUsers.map((s) => s.role).sort()).toEqual([
      'ADMIN',
      'BILLING_CLERK',
      'MANAGER',
      'READER',
      'SUPPORT',
    ])
    expect(dataset.reader.role).toBe('READER')
    expect(dataset.reader.email).toBe('reader@example.invalid')
    expect(dataset.tariffs).toHaveLength(4)
    expect(dataset.billingSettings).toHaveLength(1)
    expect(dataset.billingSettings[0]?.dueDay).toBe(15)
    expect(dataset.billingSettings[0]?.reminderDays).toEqual([12, 15])
    expect(dataset.billingSettings[0]?.lateFeeDay).toBe(16)
  })

  it('is repeatable for the same seed and differs when the seed changes', () => {
    const a = buildSchemaADataset(DEFAULT_SEED)
    const b = buildSchemaADataset(DEFAULT_SEED)
    const c = buildSchemaADataset(DEFAULT_SEED + 1)
    expect(a.accounts.map((row) => row.id)).toEqual(b.accounts.map((row) => row.id))
    expect(a.meters.map((row) => row.initialReadingM3)).toEqual(b.meters.map((row) => row.initialReadingM3))
    expect(a.accounts[0]?.id).not.toBe(c.accounts[0]?.id)
    expect(uuidFromKey('swums:seed:1:account:01')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
  })

  it('uses only synthetic phones, emails, and account numbers (no real resident data)', () => {
    const dataset = buildSchemaADataset(DEFAULT_SEED)
    for (const customer of dataset.customers) {
      expect(customer.name.startsWith('Synthetic Resident ')).toBe(true)
      if (customer.phone) expect(customer.phone).toMatch(/^\+2547[0-9]{8}$/)
      if (customer.email) expect(customer.email.endsWith('@example.invalid')).toBe(true)
    }
    for (const account of dataset.accounts) {
      expect(account.accountNumber).toMatch(/^SYN-\d{2}$/)
    }
    for (const staff of dataset.staffUsers) {
      expect(staff.email.endsWith('@example.invalid')).toBe(true)
    }
  })

  it('refuses to seed when ENVIRONMENT or NODE_ENV is production', () => {
    expect(() => assertSeedEnvironmentAllowed({ ENVIRONMENT: 'production' })).toThrow(/production/)
    expect(() => assertSeedEnvironmentAllowed({ NODE_ENV: 'production' })).toThrow(/production/)
    expect(() => assertSeedEnvironmentAllowed({ NODE_ENV: 'test' })).not.toThrow()
  })
})

describe('golden GN 2703 fixtures', () => {
  it('matches the INV-09 water-charge golden table', () => {
    const tariff: TariffInput = {
      fixedChargeKes: '0',
      slabs: GN2703_DOMESTIC_SLABS.map((slab) => ({
        slabNo: slab.slabNo,
        upperM3: slab.upperM3,
        ratePerM3: slab.ratePerM3,
      })),
    }
    for (const row of GN2703_WATER_CHARGE_GOLDEN) {
      expect(waterChargeKes(tariff, row.consumptionM3)).toBe(row.chargeKes)
    }
  })
})

describe.skipIf(!baseUrl)('Postgres Schema A seed', () => {
  const database = `swums_b105_seed_${suffix}`
  let client: pg.Client

  beforeAll(async () => {
    await createDatabase(database)
    await runMigrations({
      root: dbRoot,
      sets: localSets,
      adminUrl: urlFor(database),
      migratorUrl: (() => {
        const url = new URL(urlFor(database))
        url.username = 'migrator'
        url.password = ''
        return url.toString()
      })(),
    })
    client = new pg.Client({ connectionString: urlFor(database) })
    await client.connect()
  })

  afterAll(async () => {
    await client?.end()
    await dropDatabase(database)
  })

  it('applies Schema A seed deterministically and is idempotent on re-run', async () => {
    const dataset = buildSchemaADataset(DEFAULT_SEED)
    const first = await applySchemaADataset(client, dataset, { NODE_ENV: 'test' })
    expect(first.accounts).toBe(50)

    const counts = await client.query<{
      accounts: string
      meters: string
      readings: string
      staff: string
      tariffs: string
      readers: string
    }>(`
      SELECT
        (SELECT count(*)::text FROM accounts WHERE account_number LIKE 'SYN-%') AS accounts,
        (SELECT count(*)::text FROM meters WHERE serial_number LIKE 'SYN-MTR-%') AS meters,
        (SELECT count(*)::text FROM meter_readings mr
           JOIN meters m ON m.id = mr.meter_id
          WHERE m.serial_number LIKE 'SYN-MTR-%') AS readings,
        (SELECT count(*)::text FROM staff_users WHERE email LIKE '%@example.invalid') AS staff,
        (SELECT count(*)::text FROM tariffs WHERE source = 'GN 2703' AND status = 'PUBLISHED') AS tariffs,
        (SELECT count(*)::text FROM staff_users WHERE role = 'READER' AND active) AS readers
    `)
    expect(counts.rows[0]).toEqual({
      accounts: '50',
      meters: '50',
      readings: String(50 * 3),
      staff: '5',
      tariffs: '4',
      readers: '1',
    })

    const domesticSlabs = await client.query<{ slab_no: number; upper_m3: string | null; rate_per_m3: string }>(
      `SELECT slab_no, upper_m3::text, rate_per_m3::text
         FROM tariff_slabs
        WHERE tariff_id = (
          SELECT id FROM tariffs
           WHERE customer_category = 'DOMESTIC' AND source = 'GN 2703' AND status = 'PUBLISHED'
        )
        ORDER BY slab_no`,
    )
    expect(
      domesticSlabs.rows.map((row) => ({
        slabNo: row.slab_no,
        upperM3: row.upper_m3,
        ratePerM3: row.rate_per_m3,
      })),
    ).toEqual(
      GN2703_DOMESTIC_SLABS.map((slab) => ({
        slabNo: slab.slabNo,
        upperM3: slab.upperM3 === null ? null : Number(slab.upperM3).toFixed(3),
        ratePerM3: Number(slab.ratePerM3).toFixed(2),
      })),
    )

    const idsBefore = await client.query<{ id: string }>(
      `SELECT id FROM accounts WHERE account_number = 'SYN-01'`,
    )
    const second = await applySchemaADataset(client, buildSchemaADataset(DEFAULT_SEED), { NODE_ENV: 'test' })
    expect(second.accounts).toBe(50)
    const idsAfter = await client.query<{ id: string }>(
      `SELECT id FROM accounts WHERE account_number = 'SYN-01'`,
    )
    expect(idsAfter.rows[0]?.id).toBe(idsBefore.rows[0]?.id)
    expect(idsAfter.rows[0]?.id).toBe(dataset.accounts[0]?.id)

    const openAssignments = await client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM meter_assignments WHERE to_date IS NULL`,
    )
    expect(openAssignments.rows[0]?.n).toBe('50')
  })

  it('refuses applySchemaADataset under production env even with a live connection', async () => {
    await expect(
      applySchemaADataset(client, buildSchemaADataset(DEFAULT_SEED), { ENVIRONMENT: 'production' }),
    ).rejects.toThrow(/production/)
  })
})
