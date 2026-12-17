import {
  AMOUNT_SCALE,
  BillingInputError,
  RATE_SCALE,
  VOLUME_SCALE,
  formatAmount,
  formatFixed,
  parseDecimal,
} from './decimal'

/** One stored slab (spec §4 TariffSlab): cumulative upper limit, NULL only on the last slab. */
export type TariffSlabInput = {
  slabNo: number
  upperM3: string | null
  ratePerM3: string
}

export type TariffInput = {
  slabs: readonly TariffSlabInput[]
  /** Added once per invoice. KSh 0 at launch (spec §7.1). */
  fixedChargeKes?: string
}

export type Slab = {
  slabNo: number
  lower: bigint
  upper: bigint | null
  rate: bigint
}

export type Tariff = {
  slabs: readonly Slab[]
  fixedCharge: bigint
}

export type SlabCharge = {
  slabNo: number
  lowerM3: string
  upperM3: string | null
  quantityM3: string
  ratePerM3: string
  amountKes: string
}

export type WaterCharge = {
  amount: bigint
  blocks: SlabCharge[]
}

// Integer digits allowed by the spec §4 column types.
const UPPER_DIGITS = 7 // NUMERIC(10,3)
const RATE_DIGITS = 8 // NUMERIC(10,2)
const FIXED_CHARGE_DIGITS = 12 // NUMERIC(14,2)

/**
 * Validates a tariff the way publishing does (spec §7.1): slab_no runs 1..n
 * without gaps, upper_m3 strictly increases, and exactly the last slab is open.
 */
export function parseTariff(input: TariffInput): Tariff {
  if (!Array.isArray(input.slabs) || input.slabs.length === 0) {
    throw new BillingInputError('tariff needs at least one slab')
  }
  const sorted = [...input.slabs].sort((a, b) => a.slabNo - b.slabNo)
  const slabs: Slab[] = []
  let lower = 0n
  sorted.forEach((slab, index) => {
    const expectedNo = index + 1
    if (slab.slabNo !== expectedNo) {
      throw new BillingInputError(`slab numbers must run 1..${sorted.length} without gaps; found ${slab.slabNo} at ${expectedNo}`)
    }
    const isLast = index === sorted.length - 1
    const rate = parseDecimal(slab.ratePerM3, `slab ${slab.slabNo} rate_per_m3`, RATE_SCALE, RATE_DIGITS)
    if (slab.upperM3 === null) {
      if (!isLast) throw new BillingInputError(`only the last slab may be open-ended; slab ${slab.slabNo} has no upper_m3`)
      slabs.push({ slabNo: slab.slabNo, lower, upper: null, rate })
      return
    }
    if (isLast) throw new BillingInputError(`the last slab must be open-ended; slab ${slab.slabNo} has upper_m3`)
    const upper = parseDecimal(slab.upperM3, `slab ${slab.slabNo} upper_m3`, VOLUME_SCALE, UPPER_DIGITS)
    if (upper <= lower) {
      throw new BillingInputError(`upper_m3 must strictly increase; slab ${slab.slabNo} is ${slab.upperM3}`)
    }
    slabs.push({ slabNo: slab.slabNo, lower, upper, rate })
    lower = upper
  })
  const fixedCharge =
    parseDecimal(input.fixedChargeKes ?? '0', 'fixed_charge', RATE_SCALE, FIXED_CHARGE_DIGITS) * 10n ** BigInt(AMOUNT_SCALE - RATE_SCALE)
  return { slabs, fixedCharge }
}

/**
 * Incremental block pricing at full precision (spec §7.1):
 * sum over slabs of rate × max(0, min(volume, upper) − lower).
 * `volume` is in 0.001 m³; the result is in 0.00001 KSh.
 */
export function waterChargeFor(tariff: Tariff, volume: bigint): WaterCharge {
  if (volume < 0n) throw new BillingInputError('consumption must not be negative')
  let amount = 0n
  const blocks: SlabCharge[] = []
  for (const slab of tariff.slabs) {
    const top = slab.upper === null || volume < slab.upper ? volume : slab.upper
    const quantity = top - slab.lower
    if (quantity <= 0n) break
    const blockAmount = quantity * slab.rate
    amount += blockAmount
    blocks.push({
      slabNo: slab.slabNo,
      lowerM3: formatFixed(slab.lower, VOLUME_SCALE),
      upperM3: slab.upper === null ? null : formatFixed(slab.upper, VOLUME_SCALE),
      quantityM3: formatFixed(quantity, VOLUME_SCALE),
      ratePerM3: formatFixed(slab.rate, RATE_SCALE),
      amountKes: formatAmount(blockAmount),
    })
  }
  return { amount, blocks }
}
