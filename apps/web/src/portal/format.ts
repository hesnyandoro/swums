import type { Locale } from '../i18n'
import { NAIROBI_TIME_ZONE } from '../i18n'

export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '')
}

/** 60 → "1:00", 45 → "0:45". */
export function formatCountdown(seconds: number): string {
  const safe = Math.max(0, seconds)
  const minutes = Math.floor(safe / 60)
  const rest = safe % 60
  return `${minutes}:${String(rest).padStart(2, '0')}`
}

/** YYYY-MM-DD as a Nairobi calendar date. Noon UTC stays on that date in +03:00. */
export function formatNairobiDate(isoDate: string, locale: Locale): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!match) return isoDate
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const instant = new Date(Date.UTC(year, month - 1, day, 12, 0, 0))
  return new Intl.DateTimeFormat(locale, {
    timeZone: NAIROBI_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(instant)
}
