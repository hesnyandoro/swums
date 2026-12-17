const NAIROBI = 'Africa/Nairobi'

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((item) => item.type === type)?.value ?? ''
}

/** Calendar date in Africa/Nairobi, YYYY-MM-DD. */
export function nairobiDate(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: NAIROBI,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  return `${part(parts, 'year')}-${part(parts, 'month')}-${part(parts, 'day')}`
}

/** ISO 8601 with the explicit +03:00 offset. Nairobi has no daylight saving. */
export function nairobiTimestamp(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: NAIROBI,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const date = `${part(parts, 'year')}-${part(parts, 'month')}-${part(parts, 'day')}`
  const time = `${part(parts, 'hour')}:${part(parts, 'minute')}:${part(parts, 'second')}`
  return `${date}T${time}+03:00`
}

/** A cached route older than this is shown as stale until the reader refreshes it. */
export const ROUTE_STALE_MS = 18 * 60 * 60 * 1000

export function routeIsStale(generatedAt: string, now: Date): boolean {
  const generated = Date.parse(generatedAt)
  if (Number.isNaN(generated)) return true
  return now.getTime() - generated > ROUTE_STALE_MS
}
