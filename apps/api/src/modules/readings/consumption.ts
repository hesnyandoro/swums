/**
 * Server-side consumption, rollover and anomaly flags (spec §8.1, INV-19).
 * Rollover formula: (10^dial_digits − previous) + current on the same meter.
 */

import type { ReadingException } from '@swums/api-contract'
import { formatVolumeM3, parseVolumeM3 } from './volume'

/** Spec example: high when consumption is hundreds of m³ vs a ~20 m³ average. */
export const HIGH_CONSUMPTION_THRESHOLD_M3 = '500.000'

export type ConsumptionResult = {
  /** Null when value or previous is missing (NO_ACCESS / METER_FAULTY / first read). */
  consumptionM3: string | null
  exceptionCode: ReadingException
  /** Rollover formula result when current < previous; otherwise null. */
  rolloverConsumptionM3: string | null
}

/**
 * Recompute consumption from the server's previous reading on the same meter.
 * Field exceptions NO_ACCESS / METER_FAULTY take precedence (no value to compare).
 */
export function recomputeConsumption(input: {
  readingValue: string | null
  previousValue: string | null
  dialDigits: number
  fieldException: 'NONE' | 'NO_ACCESS' | 'METER_FAULTY'
}): ConsumptionResult {
  if (input.fieldException === 'NO_ACCESS' || input.fieldException === 'METER_FAULTY') {
    return {
      consumptionM3: null,
      exceptionCode: input.fieldException,
      rolloverConsumptionM3: null,
    }
  }

  if (input.readingValue === null) {
    return { consumptionM3: null, exceptionCode: 'NONE', rolloverConsumptionM3: null }
  }

  if (input.previousValue === null) {
    return { consumptionM3: null, exceptionCode: 'NONE', rolloverConsumptionM3: null }
  }

  const current = parseVolumeM3(input.readingValue)
  const previous = parseVolumeM3(input.previousValue)

  if (current >= previous) {
    const consumption = formatVolumeM3(current - previous)
    const high = parseVolumeM3(consumption) >= parseVolumeM3(HIGH_CONSUMPTION_THRESHOLD_M3)
    return {
      consumptionM3: consumption,
      exceptionCode: high ? 'HIGH_CONSUMPTION' : 'NONE',
      rolloverConsumptionM3: null,
    }
  }

  // current < previous: rollover when previous is near the top of the dial face
  // (common mechanical wrap); otherwise NEGATIVE for clerk review (spec §8.1).
  const modulus = 10n ** BigInt(input.dialDigits) * 1000n
  const nearTop = previous >= (modulus * 8n) / 10n
  const nearBottom = current <= modulus / 5n
  if (nearTop && nearBottom) {
    const rollover = modulus - previous + current
    return {
      consumptionM3: formatVolumeM3(rollover),
      exceptionCode: 'ROLLOVER_SUSPECTED',
      rolloverConsumptionM3: formatVolumeM3(rollover),
    }
  }

  return {
    consumptionM3: null,
    exceptionCode: 'NEGATIVE',
    rolloverConsumptionM3: null,
  }
}
