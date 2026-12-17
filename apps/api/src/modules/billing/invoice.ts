import {
  AMOUNT_SCALE,
  BillingInputError,
  VOLUME_SCALE,
  formatAmount,
  formatFixed,
  mulDivHalfUp,
  parseDecimal,
  roundHalfUpToShilling,
} from './decimal'
import { parseTariff, waterChargeFor, type SlabCharge, type TariffInput } from './tariff'

/** A 25th-to-25th reading month (or a short first/last slice). Dates are resolved in catchup.ts. */
export type WaterSliceInput = {
  days: number
  label?: string
}

export type InvoiceLineType = 'WATER' | 'FIXED_CHARGE' | 'ROUNDING'

export type InvoiceLineDraft = {
  lineType: InvoiceLineType
  description: string
  quantityM3: string | null
  unitRateKes: string | null
  /** Full precision (up to 5 decimals); the slab rate times a 0.001 m³ volume can need 3. */
  amountKes: string
  /** WATER lines only: the slab blocks that explain the line. */
  blocks?: SlabCharge[]
}

export type WaterInvoice = {
  consumptionM3: string
  lines: InvoiceLineDraft[]
  /** Sum of the lines before rounding, full precision. */
  subtotalKes: string
  roundingKes: string
  /** Whole shillings, half-up (spec §4, §7.2). */
  totalKes: string
}

// NUMERIC(12,3) readings and usage.
const CONSUMPTION_DIGITS = 9

/**
 * Splits a volume across slices pro-rata by days (spec §7.1): every slice but
 * the last gets volume × days ÷ total days, half-up to 0.001 m³; the last
 * takes the remainder so the slices add up exactly.
 */
export function splitVolumeByDays(consumptionM3: string, days: readonly number[]): string[] {
  const volume = parseDecimal(consumptionM3, 'consumption_m3', VOLUME_SCALE, CONSUMPTION_DIGITS)
  return splitScaled(volume, days).map((part) => formatFixed(part, VOLUME_SCALE))
}

/**
 * Prices one invoice's water: one WATER line per slice, each priced on its own
 * block ladder at full precision, an optional FIXED_CHARGE line, then the total
 * rounded once to the whole shilling with the difference as a ROUNDING line.
 * Pure: no clock, database or I/O.
 */
export function calculateWaterInvoice(
  tariffInput: TariffInput,
  consumptionM3: string,
  slices: readonly WaterSliceInput[] = [{ days: 1 }],
): WaterInvoice {
  const tariff = parseTariff(tariffInput)
  const volume = parseDecimal(consumptionM3, 'consumption_m3', VOLUME_SCALE, CONSUMPTION_DIGITS)
  const parts = splitScaled(
    volume,
    slices.map((slice) => slice.days),
  )

  const lines: InvoiceLineDraft[] = []
  let subtotal = 0n
  parts.forEach((part, index) => {
    const charge = waterChargeFor(tariff, part)
    subtotal += charge.amount
    lines.push({
      lineType: 'WATER',
      description: slices[index]?.label ?? 'Water',
      quantityM3: formatFixed(part, VOLUME_SCALE),
      unitRateKes: null,
      amountKes: formatAmount(charge.amount),
      blocks: charge.blocks,
    })
  })

  if (tariff.fixedCharge > 0n) {
    subtotal += tariff.fixedCharge
    lines.push({
      lineType: 'FIXED_CHARGE',
      description: 'Fixed charge',
      quantityM3: null,
      unitRateKes: null,
      amountKes: formatAmount(tariff.fixedCharge),
    })
  }

  const total = roundHalfUpToShilling(subtotal)
  const rounding = total - subtotal
  if (rounding !== 0n) {
    lines.push({
      lineType: 'ROUNDING',
      description: 'Rounding to the whole shilling',
      quantityM3: null,
      unitRateKes: null,
      amountKes: formatAmount(rounding),
    })
  }

  return {
    consumptionM3: formatFixed(volume, VOLUME_SCALE),
    lines,
    subtotalKes: formatAmount(subtotal),
    roundingKes: formatAmount(rounding),
    totalKes: formatFixed(total / 10n ** BigInt(AMOUNT_SCALE), 0),
  }
}

/** Water charge before rounding for a single period, e.g. "720.135" for 6.001 m³. */
export function waterChargeKes(tariffInput: TariffInput, consumptionM3: string): string {
  const volume = parseDecimal(consumptionM3, 'consumption_m3', VOLUME_SCALE, CONSUMPTION_DIGITS)
  return formatAmount(waterChargeFor(parseTariff(tariffInput), volume).amount)
}

function splitScaled(volume: bigint, days: readonly number[]): bigint[] {
  if (days.length === 0) throw new BillingInputError('at least one slice is required')
  for (const d of days) {
    if (!Number.isSafeInteger(d) || d <= 0) {
      throw new BillingInputError(`slice days must be positive whole numbers, got ${String(d)}`)
    }
  }
  const total = BigInt(days.reduce((sum, d) => sum + d, 0))
  const parts: bigint[] = []
  let assigned = 0n
  days.forEach((d, index) => {
    const part = index === days.length - 1 ? volume - assigned : mulDivHalfUp(volume, BigInt(d), total)
    parts.push(part)
    assigned += part
  })
  return parts
}
