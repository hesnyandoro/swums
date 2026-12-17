import { BillingInputError } from './decimal'
import { calculateWaterInvoice, type WaterInvoice } from './invoice'
import type { TariffInput } from './tariff'

/**
 * Catch-up slicing (spec §7.1, INV-10). Dates are civil dates as ISO strings
 * ("2026-12-25"), never Date objects or timestamps, so no time zone or clock
 * can move a boundary. Pure: no clock, database or I/O.
 */

const ROUND_DAY = 25
const WINDOW_FIRST_DAY = 22
const WINDOW_LAST_DAY = 28
const MS_PER_DAY = 86_400_000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

type CivilDate = { year: number; month: number; day: number }

/** Where the billed interval starts: T for the first period, else the previous reading's round date. */
export type PeriodStart =
  | { kind: 'OPENING'; openingBalanceDate: string }
  | { kind: 'PREVIOUS_READING'; roundDate: string }

export type CatchUpSlice = {
  /** Inclusive. */
  startDate: string
  /** Exclusive; always a 25th. */
  endDate: string
  days: number
  /** The reading month this slice belongs to: YYYY-MM of its end date. */
  periodYyyyMm: string
  label: string
}

export type CatchUpInvoiceInput = {
  consumptionM3: string
  periodStart: PeriodStart
  /** The current reading's round_date (see resolveRoundDate). */
  currentRoundDate: string
}

export type CatchUpInvoice = WaterInvoice & {
  /** YYYY-MM of the invoice and billing run: the reading month ending on the current round date. */
  periodYyyyMm: string
  slices: CatchUpSlice[]
}

/** True when the reading date is the 22nd to the 28th inclusive (25th ± 3 days). */
export function isInRoundWindow(readingDate: string): boolean {
  const { day } = parseCivilDate(readingDate, 'reading_date')
  return day >= WINDOW_FIRST_DAY && day <= WINDOW_LAST_DAY
}

/**
 * A reading's round_date: that month's 25th when the reading date is in the
 * 22nd–28th window; otherwise the round an admin assigned, which must be a 25th.
 */
export function resolveRoundDate(readingDate: string, adminAssignedRoundDate?: string | null): string {
  const reading = parseCivilDate(readingDate, 'reading_date')
  const assigned =
    adminAssignedRoundDate === undefined || adminAssignedRoundDate === null
      ? null
      : parseRoundDate(adminAssignedRoundDate, 'round_date')

  if (reading.day >= WINDOW_FIRST_DAY && reading.day <= WINDOW_LAST_DAY) {
    const automatic = formatCivilDate({ ...reading, day: ROUND_DAY })
    if (assigned !== null && formatCivilDate(assigned) !== automatic) {
      throw new BillingInputError(
        `reading_date ${readingDate} is in the 22nd–28th window, so round_date is ${automatic}, not ${adminAssignedRoundDate}`,
      )
    }
    return automatic
  }
  if (assigned === null) {
    throw new BillingInputError(`reading_date ${readingDate} is outside the 22nd–28th window; an admin must assign the round`)
  }
  return formatCivilDate(assigned)
}

/** YYYY-MM of a round date, e.g. "2027-01" for 2027-01-25. */
export function readingMonth(roundDate: string): string {
  const { year, month } = parseRoundDate(roundDate, 'round_date')
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

/**
 * Splits [start, currentRoundDate) at every 25th strictly after the start and
 * strictly before the current round date. The first period starts at T, which
 * need not be a 25th; the first slice may be short.
 */
export function catchUpSlices(periodStart: PeriodStart, currentRoundDate: string): CatchUpSlice[] {
  const start =
    periodStart.kind === 'OPENING'
      ? parseCivilDate(periodStart.openingBalanceDate, 'opening_balance_date')
      : parseRoundDate(periodStart.roundDate, 'previous round_date')
  const end = parseRoundDate(currentRoundDate, 'current round_date')
  const startDay = toDayNumber(start)
  const endDay = toDayNumber(end)
  if (endDay <= startDay) {
    throw new BillingInputError(
      `current round_date ${formatCivilDate(end)} must be after the period start ${formatCivilDate(start)}`,
    )
  }

  const boundaries: CivilDate[] = []
  let next = start.day < ROUND_DAY ? { ...start, day: ROUND_DAY } : nextMonth25(start)
  while (toDayNumber(next) < endDay) {
    boundaries.push(next)
    next = nextMonth25(next)
  }

  const points = [start, ...boundaries, end]
  return points.slice(1).map((sliceEnd, index) => {
    const sliceStart = points[index] as CivilDate
    return {
      startDate: formatCivilDate(sliceStart),
      endDate: formatCivilDate(sliceEnd),
      days: toDayNumber(sliceEnd) - toDayNumber(sliceStart),
      periodYyyyMm: readingMonth(formatCivilDate(sliceEnd)),
      label: `Water ${formatLabelDate(sliceStart)} – ${formatLabelDate(sliceEnd)}`,
    }
  })
}

/**
 * One invoice for the interval: one WATER line per 25th-to-25th slice, the
 * volume split pro-rata by days (remainder on the last slice), each slice on
 * its own block ladder, the total rounded once (B1.06 calculateWaterInvoice).
 */
export function calculateCatchUpInvoice(tariff: TariffInput, input: CatchUpInvoiceInput): CatchUpInvoice {
  const slices = catchUpSlices(input.periodStart, input.currentRoundDate)
  const invoice = calculateWaterInvoice(
    tariff,
    input.consumptionM3,
    slices.map((slice) => ({ days: slice.days, label: slice.label })),
  )
  return { ...invoice, periodYyyyMm: readingMonth(input.currentRoundDate), slices }
}

function parseCivilDate(value: unknown, field: string): CivilDate {
  if (typeof value !== 'string') {
    throw new BillingInputError(`${field} must be an ISO date string (YYYY-MM-DD), not ${typeof value}`)
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw new BillingInputError(`${field} must be YYYY-MM-DD, got '${value}'`)
  const date = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
  // Date.UTC maps years 0–99 to 1900–1999.
  if (date.year < 1900) throw new BillingInputError(`${field} is out of range: '${value}'`)
  if (date.month < 1 || date.month > 12 || date.day < 1 || date.day > daysInMonth(date.year, date.month)) {
    throw new BillingInputError(`${field} is not a calendar date: '${value}'`)
  }
  return date
}

function parseRoundDate(value: unknown, field: string): CivilDate {
  const date = parseCivilDate(value, field)
  if (date.day !== ROUND_DAY) {
    throw new BillingInputError(`${field} must be a 25th, got '${String(value)}'`)
  }
  return date
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function toDayNumber({ year, month, day }: CivilDate): number {
  return Date.UTC(year, month - 1, day) / MS_PER_DAY
}

function nextMonth25({ year, month }: CivilDate): CivilDate {
  return month === 12 ? { year: year + 1, month: 1, day: ROUND_DAY } : { year, month: month + 1, day: ROUND_DAY }
}

function formatCivilDate({ year, month, day }: CivilDate): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function formatLabelDate({ year, month, day }: CivilDate): string {
  return `${day} ${MONTHS[month - 1]} ${year}`
}
