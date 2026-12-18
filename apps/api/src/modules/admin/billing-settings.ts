/**
 * B3.03 billing settings: read current version, append a new effective-dated version.
 */

import type { BillingSettings } from '@swums/api-contract'
import type { Clock } from '../../clock'
import { type SqlClient } from '../ledger'
import { insertAudit, resolveStaff } from './audit'
import { AdminError } from './errors'
import { formatDateOnly } from './time'

function mapSettings(row: {
  id: string
  effective_from: Date | string
  late_fee_kes: string
  deposit_kes: string
  reconnection_fee_kes: string
  vat_enabled: boolean
  vat_rate: string | null
  due_day: number
  proof_days_before_due: number
  reminder_days: number[]
  late_fee_day: number
  late_fee_block_alert_days: number
}): BillingSettings {
  return {
    id: row.id,
    effective_from: formatDateOnly(row.effective_from),
    late_fee_kes: wholeShillings(row.late_fee_kes),
    deposit_kes: wholeShillings(row.deposit_kes),
    reconnection_fee_kes: wholeShillings(row.reconnection_fee_kes),
    vat_enabled: row.vat_enabled,
    vat_rate: row.vat_rate === null ? null : normalizePercent(row.vat_rate),
    due_day: row.due_day,
    proof_days_before_due: row.proof_days_before_due,
    reminder_days: row.reminder_days,
    late_fee_day: row.late_fee_day,
    late_fee_block_alert_days: row.late_fee_block_alert_days,
  }
}

export async function getBillingSettings(
  client: SqlClient,
  clock: Clock,
): Promise<BillingSettings> {
  const today = clock.todayNairobi()
  const result = await client.query<{
    id: string
    effective_from: Date | string
    late_fee_kes: string
    deposit_kes: string
    reconnection_fee_kes: string
    vat_enabled: boolean
    vat_rate: string | null
    due_day: number
    proof_days_before_due: number
    reminder_days: number[]
    late_fee_day: number
    late_fee_block_alert_days: number
  }>(
    `SELECT id, effective_from, late_fee_kes::text AS late_fee_kes, deposit_kes::text AS deposit_kes,
            reconnection_fee_kes::text AS reconnection_fee_kes, vat_enabled, vat_rate::text AS vat_rate,
            due_day, proof_days_before_due, reminder_days, late_fee_day, late_fee_block_alert_days
       FROM billing_settings
      WHERE effective_from <= $1::date
      ORDER BY effective_from DESC
      LIMIT 1`,
    [today],
  )
  const row = result.rows[0]
  if (!row) {
    // Fall back to the earliest row if none are effective yet.
    const any = await client.query<typeof result.rows[0]>(
      `SELECT id, effective_from, late_fee_kes::text AS late_fee_kes, deposit_kes::text AS deposit_kes,
              reconnection_fee_kes::text AS reconnection_fee_kes, vat_enabled, vat_rate::text AS vat_rate,
              due_day, proof_days_before_due, reminder_days, late_fee_day, late_fee_block_alert_days
         FROM billing_settings
        ORDER BY effective_from ASC
        LIMIT 1`,
    )
    if (!any.rows[0]) throw new AdminError('NOT_FOUND', 'No billing settings configured')
    return mapSettings(any.rows[0])
  }
  return mapSettings(row)
}

export async function updateBillingSettings(
  client: SqlClient,
  input: {
    body: Omit<BillingSettings, 'id'>
    actorEmail: string
    requestId?: string | null
  },
): Promise<BillingSettings> {
  const staff = await resolveStaff(client, input.actorEmail).catch(() => {
    throw new AdminError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
  })
  const body = input.body

  // Mirror DB check constraints with clear API errors.
  if (body.deposit_kes !== '0') {
    throw new AdminError('VALIDATION_FAILED', 'deposit_kes must be 0 at launch')
  }
  if (body.vat_enabled && body.vat_rate === null) {
    throw new AdminError('VALIDATION_FAILED', 'vat_rate is required when vat_enabled is true')
  }
  if (body.proof_days_before_due >= body.due_day) {
    throw new AdminError('VALIDATION_FAILED', 'proof_days_before_due must be less than due_day')
  }
  if (body.late_fee_day <= body.due_day || body.late_fee_day > 28) {
    throw new AdminError('VALIDATION_FAILED', 'late_fee_day must be > due_day and <= 28')
  }
  if (body.late_fee_day + body.late_fee_block_alert_days > 28) {
    throw new AdminError('VALIDATION_FAILED', 'late_fee_day + late_fee_block_alert_days must be <= 28')
  }
  for (const day of body.reminder_days) {
    if (day < 1 || day > body.due_day) {
      throw new AdminError('VALIDATION_FAILED', 'reminder_days must be between 1 and due_day')
    }
  }

  try {
    const inserted = await client.query<{
      id: string
      effective_from: Date | string
      late_fee_kes: string
      deposit_kes: string
      reconnection_fee_kes: string
      vat_enabled: boolean
      vat_rate: string | null
      due_day: number
      proof_days_before_due: number
      reminder_days: number[]
      late_fee_day: number
      late_fee_block_alert_days: number
    }>(
      `INSERT INTO billing_settings (
         effective_from, late_fee_kes, deposit_kes, reconnection_fee_kes,
         vat_enabled, vat_rate, due_day, proof_days_before_due, reminder_days,
         late_fee_day, late_fee_block_alert_days, created_by
       ) VALUES (
         $1::date, $2::numeric, $3::numeric, $4::numeric,
         $5, $6::numeric, $7, $8, $9::smallint[],
         $10, $11, $12
       )
       RETURNING id, effective_from, late_fee_kes::text AS late_fee_kes, deposit_kes::text AS deposit_kes,
                 reconnection_fee_kes::text AS reconnection_fee_kes, vat_enabled, vat_rate::text AS vat_rate,
                 due_day, proof_days_before_due, reminder_days, late_fee_day, late_fee_block_alert_days`,
      [
        body.effective_from,
        body.late_fee_kes,
        body.deposit_kes,
        body.reconnection_fee_kes,
        body.vat_enabled,
        body.vat_rate,
        body.due_day,
        body.proof_days_before_due,
        body.reminder_days,
        body.late_fee_day,
        body.late_fee_block_alert_days,
        staff.id,
      ],
    )
    const row = inserted.rows[0]!
    await insertAudit(client, {
      staffId: staff.id,
      action: 'billing_settings.create',
      entityType: 'billing_settings',
      entityId: row.id,
      newValues: {
        effective_from: body.effective_from,
        due_day: body.due_day,
        late_fee_day: body.late_fee_day,
        late_fee_kes: body.late_fee_kes,
      },
      requestId: input.requestId,
    })
    return mapSettings(row)
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      ((error as { code?: string }).code === '23505' || (error as { code?: string }).code === '23514')
    ) {
      throw new AdminError(
        'VALIDATION_FAILED',
        'Billing settings failed validation or effective_from already exists',
        { cause: error },
      )
    }
    throw error
  }
}

function wholeShillings(amountKes: string): string {
  const match = /^(0|[1-9]\d*)(?:\.0{1,2})?$/.exec(amountKes)
  return match?.[1] ?? amountKes.split('.')[0] ?? amountKes
}

function normalizePercent(value: string): string {
  const [integer, fraction = ''] = value.split('.')
  if (!fraction) return integer
  return `${integer}.${fraction.slice(0, 2)}`
}
