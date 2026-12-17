import { describe, expect, it } from 'vitest'
import { SAMPLE_INSTANT } from '../../src/i18n'
import { nairobiDate, nairobiTimestamp } from '../../src/read/clock'
import { classifyMovement, readingFromDials } from '../../src/read/volume'

describe('D5 meter dials', () => {
  it('accepts up to three decimal dials, for example 1234.567', () => {
    expect(readingFromDials('1234', '567', 5)).toEqual({ ok: true, value: '1234.567' })
    expect(readingFromDials('01234', '50', 5)).toEqual({ ok: true, value: '1234.50' })
    expect(readingFromDials('0', '', 5)).toEqual({ ok: true, value: '0' })
  })

  it('rejects a fourth decimal dial and a whole part longer than the meter', () => {
    expect(readingFromDials('1234', '5678', 5)).toEqual({ ok: false, issue: 'decimal' })
    expect(readingFromDials('123456', '1', 5)).toEqual({ ok: false, issue: 'whole' })
    expect(readingFromDials('', '567', 5)).toEqual({ ok: false, issue: 'empty' })
  })

  it('classifies high use, rollover, and a negative drop', () => {
    expect(classifyMovement('1280.000', '1225.000', 5)).toBe('high')
    expect(classifyMovement('10.000', '99990.000', 5)).toBe('rollover')
    expect(classifyMovement('1000.000', '1225.000', 5)).toBe('negative')
    expect(classifyMovement('1234.567', '1225.000', 5)).toBe('ok')
  })

  it('stamps the capture in Africa/Nairobi with an explicit offset', () => {
    expect(nairobiDate(SAMPLE_INSTANT)).toBe('2026-12-18')
    expect(nairobiTimestamp(SAMPLE_INSTANT)).toBe('2026-12-18T00:03:00+03:00')
  })
})
