import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  AsOfClock,
  ClockOverrideError,
  PRODUCTION_CLOCK_OVERRIDE_KEYS,
  SystemClock,
  assertProductionClockGuard,
  createClock,
  extractProductionVars,
  formatNairobiDate,
  isProductionLike,
  parseAsOfInstant,
} from '../apps/api/src/clock/index'

const toml = readFileSync(new URL('../apps/api/wrangler.toml', import.meta.url), 'utf8')

describe('as-of clock (spec §11 test-only override)', () => {
  it('SystemClock reports Africa/Nairobi calendar dates', () => {
    const clock = new SystemClock()
    const now = clock.now()
    expect(clock.todayNairobi()).toBe(formatNairobiDate(now))
    expect(clock.todayNairobi()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('AsOfClock pins now and Nairobi today for schedule dry runs', () => {
    // 12th at mid-morning EAT (reminder day).
    const clock = new AsOfClock('2027-01-12')
    expect(clock.todayNairobi()).toBe('2027-01-12')
    expect(clock.now().toISOString()).toBe('2027-01-12T06:00:00.000Z')

    for (const day of ['2027-01-15', '2027-01-16', '2027-01-25', '2027-01-29'] as const) {
      expect(new AsOfClock(day).todayNairobi()).toBe(day)
    }
  })

  it('parseAsOfInstant accepts ISO instants and day-only values', () => {
    expect(parseAsOfInstant('2027-01-16T12:34:56.000Z').toISOString()).toBe('2027-01-16T12:34:56.000Z')
    expect(parseAsOfInstant(new Date('2027-02-01T00:00:00.000Z')).toISOString()).toBe(
      '2027-02-01T00:00:00.000Z',
    )
    expect(() => parseAsOfInstant('not-a-date')).toThrow(ClockOverrideError)
  })

  it('createClock uses the system clock when no override is set', () => {
    const clock = createClock({ NODE_ENV: 'test' })
    expect(clock).toBeInstanceOf(SystemClock)
  })

  it('createClock activates AsOfClock in test mode when ALLOW_AS_OF_CLOCK=true', () => {
    const clock = createClock(
      { NODE_ENV: 'test', ALLOW_AS_OF_CLOCK: 'true', AS_OF: '2027-01-16' },
    )
    expect(clock).toBeInstanceOf(AsOfClock)
    expect(clock.todayNairobi()).toBe('2027-01-16')
  })

  it('createClock accepts an explicit asOf option under the same guard', () => {
    const clock = createClock({ NODE_ENV: 'development', ALLOW_AS_OF_CLOCK: 'true' }, { asOf: '2027-01-25' })
    expect(clock.todayNairobi()).toBe('2027-01-25')
  })

  it('hard-refuses override when NODE_ENV=production', () => {
    expect(() =>
      createClock({ NODE_ENV: 'production', ALLOW_AS_OF_CLOCK: 'true', AS_OF: '2027-01-16' }),
    ).toThrow(/refused in production/)
    expect(isProductionLike({ NODE_ENV: 'production' })).toBe(true)
  })

  it('hard-refuses override when ENVIRONMENT=production', () => {
    expect(() =>
      createClock({ ENVIRONMENT: 'production', ALLOW_AS_OF_CLOCK: 'true', AS_OF: '2027-01-12' }),
    ).toThrow(ClockOverrideError)
    expect(() =>
      createClock({ ENVIRONMENT: 'production', ALLOW_AS_OF_CLOCK: 'true' }, { asOf: '2027-01-12' }),
    ).toThrow(/refused in production/)
  })

  it('refuses override outside production unless ALLOW_AS_OF_CLOCK=true', () => {
    expect(() => createClock({ NODE_ENV: 'test', AS_OF: '2027-01-16' })).toThrow(
      /ALLOW_AS_OF_CLOCK=true/,
    )
  })
})

describe('§11 production clock config guard', () => {
  it('accepts the committed wrangler production config', () => {
    expect(() => assertProductionClockGuard(toml)).not.toThrow()
    const vars = extractProductionVars(toml)
    for (const key of PRODUCTION_CLOCK_OVERRIDE_KEYS) {
      expect(vars).not.toHaveProperty(key)
    }
  })

  it('fails if ALLOW_AS_OF_CLOCK appears under env.production.vars', () => {
    const bad = `${toml}\n\n[env.production.vars]\nALLOW_AS_OF_CLOCK = "true"\n`
    expect(() => assertProductionClockGuard(bad)).toThrow(/ALLOW_AS_OF_CLOCK/)
  })

  it('fails if AS_OF appears under env.production.vars', () => {
    const bad = `${toml}\n\n[env.production.vars]\nAS_OF = "2027-01-16"\n`
    expect(() => assertProductionClockGuard(bad)).toThrow(/AS_OF/)
  })

  it('fails if CLOCK_AS_OF or AS_OF_DATE is reachable in production vars', () => {
    expect(() =>
      assertProductionClockGuard(`${toml}\n\n[env.production.vars]\nCLOCK_AS_OF = "2027-01-16"\n`),
    ).toThrow(/CLOCK_AS_OF/)
    expect(() =>
      assertProductionClockGuard(`${toml}\n\n[env.production.vars]\nAS_OF_DATE = "2027-01-16"\n`),
    ).toThrow(/AS_OF_DATE/)
  })
})
