import { describe, expect, it } from 'vitest'
import { formatKes, formatMoney, formatNairobi, plural, translate } from '../src/i18n'

const nairobiEvening = new Date('2026-12-17T21:03:00.000Z')

describe('i18n shell', () => {
  it('formats whole shillings as KSh 3,370 in en-KE and sw-KE', () => {
    expect(formatKes(3370, 'en-KE')).toBe('KSh 3,370')
    expect(formatKes('3370', 'sw-KE')).toBe('KSh 3,370')
    expect(formatKes(3370, 'en-KE')).not.toMatch(/\u00a0/)
    expect(formatMoney('720.14', 'en-KE', 2)).toBe('KSh 720.14')
    expect(formatMoney(3370, 'sw-KE')).toBe('KSh 3,370')
  })

  it('formats that instant in Africa/Nairobi, not UTC', () => {
    const english = formatNairobi(nairobiEvening, 'en-KE')
    const swahili = formatNairobi(nairobiEvening, 'sw-KE')
    expect(english).toContain('18')
    expect(english).toContain('Dec')
    expect(english).toContain('2026')
    expect(english).toContain('00:03')
    expect(english).not.toContain('21:03')
    expect(swahili).toContain('00:03')
    expect(swahili).toContain('Des')
    expect(swahili).not.toContain('21:03')
  })

  it('selects one/other plurals for en-KE and sw-KE', () => {
    expect(plural('en-KE', 'shell.unsent', 1)).toBe('1 unsent reading')
    expect(plural('en-KE', 'shell.unsent', 2)).toBe('2 unsent readings')
    expect(plural('sw-KE', 'shell.unsent', 1)).toBe('usomaji 1 haujatumwa')
    expect(plural('sw-KE', 'shell.unsent', 2)).toBe('usomaji 2 havijatumwa')
  })

  it('keeps shell copy in both catalogs', () => {
    expect(translate('en-KE', 'portal.lede')).toContain('Online only')
    expect(translate('sw-KE', 'portal.lede')).toContain('Mtandaoni pekee')
    expect(translate('en-KE', 'shell.apiOffline')).toBe("Can't connect")
    expect(translate('sw-KE', 'shell.apiWaking')).toBe('Inaamka')
  })
})
