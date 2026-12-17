import { describe, expect, it } from 'vitest'
import { formatLocalPhone, normalizeKenyanPhone } from '../../src/portal/phone'
import { parseWholeShillings, payableWholeShillings, withinBalance } from '../../src/portal/money'
import { presentIntent } from '../../src/portal/intent'

describe('Kenyan phone numbers', () => {
  it('accepts 07, 01, and +254, and rejects other prefixes', () => {
    expect(normalizeKenyanPhone('0712 345 678')).toBe('+254712345678')
    expect(normalizeKenyanPhone('0112-345-678')).toBe('+254112345678')
    expect(normalizeKenyanPhone('+254 112 345 678')).toBe('+254112345678')
    expect(normalizeKenyanPhone('254712345678')).toBe('+254712345678')
    expect(normalizeKenyanPhone('0812345678')).toBeNull()
    expect(formatLocalPhone('+254712345678')).toBe('0712 345 678')
  })
})

describe('whole-shilling amounts', () => {
  it('defaults to the payable balance and rejects decimals, zero, and amounts above it', () => {
    expect(payableWholeShillings('3370.00')).toBe('3370')
    expect(payableWholeShillings('0.50')).toBeNull()
    expect(payableWholeShillings('-10.00')).toBeNull()
    expect(parseWholeShillings('1,500')).toBe('1500')
    expect(parseWholeShillings('1500.50')).toBeNull()
    expect(parseWholeShillings('01500')).toBeNull()
    expect(withinBalance('1500', '3370')).toBe(true)
    expect(withinBalance('3371', '3370')).toBe(false)
    expect(withinBalance('0', '3370')).toBe(false)
  })
})

describe('STK presentation', () => {
  it('shows confirmed only when a payment id is present', () => {
    expect(presentIntent({ display: 'PENDING', status: 'INITIATED', payment_id: null })).toBe('PENDING')
    expect(presentIntent({ display: 'PENDING', status: 'PENDING', payment_id: null })).toBe('PENDING')
    expect(presentIntent({ display: 'CONFIRMED', status: 'SUCCESS', payment_id: null })).toBe('CONFIRMING')
    expect(presentIntent({ display: 'CONFIRMING', status: 'SUCCESS', payment_id: null })).toBe('CONFIRMING')
    expect(presentIntent({ display: 'PENDING', status: 'SUCCESS', payment_id: '70000000-0000-4000-8000-000000000001' })).toBe(
      'CONFIRMED',
    )
    expect(presentIntent({ display: 'CANCELLED', status: 'CANCELLED', payment_id: null })).toBe('CANCELLED')
    expect(presentIntent({ display: 'FAILED', status: 'FAILED', payment_id: null })).toBe('FAILED')
    expect(presentIntent({ display: 'EXPIRED', status: 'EXPIRED', payment_id: null })).toBe('EXPIRED')
  })
})
