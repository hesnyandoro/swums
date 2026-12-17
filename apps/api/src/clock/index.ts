/**
 * Clock abstraction for scheduled jobs (spec §11).
 *
 * Jobs read "today" through a Clock so dry runs can pin an "as of" date
 * (12th, 15th, 16th, 25th, 29th, …). The override is test/dev only: production
 * refuses to activate it, and a config guard fails the build if override vars
 * appear under env.production.
 */

export const NAIROBI_TZ = 'Africa/Nairobi'

/** Forbidden in wrangler `[env.production]` (and its vars): test clock must be unreachable. */
export const PRODUCTION_CLOCK_OVERRIDE_KEYS = [
  'ALLOW_AS_OF_CLOCK',
  'AS_OF',
  'CLOCK_AS_OF',
  'AS_OF_DATE',
] as const

export class ClockOverrideError extends Error {
  readonly code = 'CLOCK_OVERRIDE_REFUSED'

  constructor(message: string) {
    super(message)
    this.name = 'ClockOverrideError'
  }
}

export type Clock = {
  /** Instant the job treats as "now" (UTC Date). */
  now(): Date
  /** Calendar date in Africa/Nairobi as YYYY-MM-DD. */
  todayNairobi(): string
}

export type ClockEnv = {
  ENVIRONMENT?: string
  NODE_ENV?: string
  ALLOW_AS_OF_CLOCK?: string
  AS_OF?: string
  CLOCK_AS_OF?: string
  AS_OF_DATE?: string
}

export function isProductionLike(env: ClockEnv): boolean {
  const environment = (env.ENVIRONMENT ?? '').trim().toLowerCase()
  const nodeEnv = (env.NODE_ENV ?? '').trim().toLowerCase()
  return environment === 'production' || nodeEnv === 'production'
}

export function asOfOverrideAllowed(env: ClockEnv): boolean {
  if (isProductionLike(env)) return false
  return (env.ALLOW_AS_OF_CLOCK ?? '').trim().toLowerCase() === 'true'
}

/** System wall clock. Always safe in production. */
export class SystemClock implements Clock {
  now(): Date {
    return new Date()
  }

  todayNairobi(): string {
    return formatNairobiDate(this.now())
  }
}

/** Fixed "as of" clock for tests and local dry runs. Never construct in production paths. */
export class AsOfClock implements Clock {
  readonly asOf: Date

  constructor(asOf: Date | string) {
    this.asOf = parseAsOfInstant(asOf)
  }

  now(): Date {
    return new Date(this.asOf.getTime())
  }

  todayNairobi(): string {
    return formatNairobiDate(this.asOf)
  }
}

/**
 * Builds the clock for a Worker or script.
 *
 * - No override → SystemClock.
 * - Override requested while production-like, or without ALLOW_AS_OF_CLOCK=true → throws.
 * - Otherwise → AsOfClock.
 */
export function createClock(env: ClockEnv, options?: { asOf?: string | Date }): Clock {
  const raw = options?.asOf ?? env.AS_OF ?? env.CLOCK_AS_OF ?? env.AS_OF_DATE
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return new SystemClock()
  }

  if (isProductionLike(env)) {
    throw new ClockOverrideError(
      'as-of clock override is refused in production (ENVIRONMENT/NODE_ENV=production)',
    )
  }
  if (!asOfOverrideAllowed(env)) {
    throw new ClockOverrideError(
      'as-of clock override requires ALLOW_AS_OF_CLOCK=true outside production',
    )
  }
  return new AsOfClock(raw)
}

export function formatNairobiDate(instant: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: NAIROBI_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant)
  const year = parts.find((p) => p.type === 'year')?.value
  const month = parts.find((p) => p.type === 'month')?.value
  const day = parts.find((p) => p.type === 'day')?.value
  if (!year || !month || !day) {
    throw new Error('failed to format Africa/Nairobi date')
  }
  return `${year}-${month}-${day}`
}

/**
 * Parses an as-of value.
 * - YYYY-MM-DD → that calendar day at 09:00 Africa/Nairobi (mid-morning job window, §5).
 * - Full ISO-8601 → that instant.
 */
export function parseAsOfInstant(value: Date | string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new ClockOverrideError('as-of date is invalid')
    return new Date(value.getTime())
  }
  const trimmed = value.trim()
  const dayOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (dayOnly) {
    const [, y, m, d] = dayOnly
    // 09:00 EAT = 06:00 UTC (Kenya is UTC+3 all year).
    const iso = `${y}-${m}-${d}T06:00:00.000Z`
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) throw new ClockOverrideError(`as-of date is invalid: ${trimmed}`)
    return date
  }
  const date = new Date(trimmed)
  if (Number.isNaN(date.getTime())) throw new ClockOverrideError(`as-of date is invalid: ${trimmed}`)
  return date
}

/**
 * Config guard (§11): production Worker config must not expose as-of override knobs.
 * Pass the wrangler.toml text (or any env.production vars dump).
 */
export function assertProductionClockGuard(wranglerToml: string): void {
  const productionVars = extractProductionVars(wranglerToml)
  for (const key of PRODUCTION_CLOCK_OVERRIDE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(productionVars, key)) {
      throw new Error(
        `§11 clock guard: production config must not set ${key} (test-only as-of clock)`,
      )
    }
  }
  const environment = productionVars.ENVIRONMENT?.trim().toLowerCase()
  if (environment && environment !== 'production') {
    throw new Error(
      `§11 clock guard: env.production ENVIRONMENT must be "production" when set (got ${productionVars.ENVIRONMENT})`,
    )
  }
}

/** Collects keys from `[env.production.vars]` and top-level keys under `[env.production]`. */
export function extractProductionVars(toml: string): Record<string, string> {
  const vars: Record<string, string> = {}
  let section: 'none' | 'production' | 'production.vars' | 'other' = 'none'

  for (const rawLine of toml.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const header = /^\[{1,2}([^[\]]+)\]{1,2}$/.exec(line)
    if (header) {
      const name = header[1] ?? ''
      if (name === 'env.production.vars') section = 'production.vars'
      else if (name === 'env.production') section = 'production'
      else section = 'other'
      continue
    }
    if (section !== 'production' && section !== 'production.vars') continue
    const kv = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*=\s*(.*)$/.exec(line)
    if (!kv) continue
    const key = kv[1] ?? kv[2] ?? kv[3]
    if (!key) continue
    // Nested tables under env.production (hyperdrive, queues, …) are not vars.
    if (section === 'production' && !PRODUCTION_CLOCK_OVERRIDE_KEYS.includes(key as (typeof PRODUCTION_CLOCK_OVERRIDE_KEYS)[number]) && key !== 'ENVIRONMENT' && key !== 'NODE_ENV') {
      continue
    }
    vars[key] = unquote(kv[4]?.trim() ?? '')
  }
  return vars
}

function unquote(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1)
  }
  return value
}
