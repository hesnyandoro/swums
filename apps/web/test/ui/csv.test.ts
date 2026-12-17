import { describe, expect, it } from 'vitest'
import { escapeCsvField, toCsv } from '../../src/ui/csv'

describe('csv export', () => {
  it('quotes commas, quotes, and line breaks, and neutralizes formulas', () => {
    expect(escapeCsvField('plain')).toBe('plain')
    expect(escapeCsvField('A, "B"')).toBe('"A, ""B"""')
    expect(escapeCsvField('hello\nworld')).toBe('"hello\nworld"')
    expect(escapeCsvField('=1+1')).toBe("'=1+1")
    expect(escapeCsvField('+254700000001')).toBe("'+254700000001")
    expect(
      toCsv(
        ['Account', 'Name'],
        [
          ['H12', 'A, "B"'],
          ['H14', '=SUM(1)'],
        ],
      ),
    ).toBe('Account,Name\r\nH12,"A, ""B"""\r\nH14,\'=SUM(1)')
  })
})
