/**
 * Row validation for account import (B3.04). Pure where possible; DB lookups
 * for existing account numbers / meter serials are applied by the service.
 */

import { formatLedgerMoney, parseLedgerMoney } from '../ledger'
import { InvalidKenyaMsisdnError, normalizeKenyaMsisdn } from '../payments/phone'
import { assertFitsDials, normalizeVolumeM3 } from '../readings/volume'
import type {
  AccountImportRawRow,
  AccountImportTotals,
  CustomerCategory,
  NormalizedAccountImportRow,
} from './types'

const ACCOUNT_NUMBER_RE = /^[A-Z0-9][A-Z0-9-]{0,19}$/
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/
const EMAIL_RE = /^[^@\s]+@[^@\s]+$/
const TARIFF_CATEGORIES = new Set<CustomerCategory>([
  'DOMESTIC',
  'MULTI_DWELLING',
  'COMMERCIAL',
  'INSTITUTION',
])

function isValidCalendarDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false
  const [ys, ms, ds] = value.split('-')
  const y = Number(ys)
  const m = Number(ms)
  const d = Number(ds)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

function normalizeOpeningBalanceKes(raw: string, errors: string[]): string | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    errors.push('opening_balance_kes is required')
    return null
  }
  try {
    // Allow zero for "no ledger entry".
    const cents = parseLedgerMoney(trimmed, 'opening_balance_kes', { allowZero: true })
    return formatLedgerMoney(cents)
  } catch (error) {
    errors.push(error instanceof Error ? error.message : 'opening_balance_kes is invalid')
    return null
  }
}

export function validateAccountImportRow(raw: AccountImportRawRow): NormalizedAccountImportRow {
  const errors: string[] = []
  const warnings: string[] = []

  const accountNumber = raw.accountNumber.trim().toUpperCase()
  if (!accountNumber) errors.push('account_number is required')
  else if (!ACCOUNT_NUMBER_RE.test(accountNumber)) {
    errors.push('account_number must match ^[A-Z0-9][A-Z0-9-]{0,19}$')
  }

  const customerName = raw.customerName.trim()
  if (!customerName) errors.push('customer_name is required')

  let phone = ''
  if (!raw.phone.trim()) {
    errors.push('phone is required')
  } else {
    try {
      phone = normalizeKenyaMsisdn(raw.phone)
    } catch (error) {
      errors.push(
        error instanceof InvalidKenyaMsisdnError ? error.message : 'phone must be a Kenyan mobile number',
      )
    }
  }

  let email: string | null = null
  if (raw.email && raw.email.trim()) {
    email = raw.email.trim().toLowerCase()
    if (!EMAIL_RE.test(email)) errors.push('email format is invalid')
  }

  const address = raw.address.trim()
  if (!address) errors.push('address is required')

  let tariffCategory: CustomerCategory = 'DOMESTIC'
  if (raw.tariffCategory && raw.tariffCategory.trim()) {
    const cat = raw.tariffCategory.trim().toUpperCase() as CustomerCategory
    if (!TARIFF_CATEGORIES.has(cat)) {
      errors.push(`tariff_category must be one of ${[...TARIFF_CATEGORIES].join(', ')}`)
    } else {
      tariffCategory = cat
    }
  }

  const openingBalanceDate = raw.openingBalanceDate.trim()
  if (!openingBalanceDate) errors.push('opening_balance_date is required')
  else if (!isValidCalendarDate(openingBalanceDate)) {
    errors.push('opening_balance_date must be a valid YYYY-MM-DD date')
  }

  let openingReadingM3 = ''
  if (!raw.openingReadingM3.trim()) {
    errors.push('opening_reading_m3 is required')
  } else {
    try {
      openingReadingM3 = normalizeVolumeM3(raw.openingReadingM3.trim(), 'opening_reading_m3')
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'opening_reading_m3 is invalid')
    }
  }

  const openingBalanceKes = normalizeOpeningBalanceKes(raw.openingBalanceKes, errors) ?? '0.00'

  const meterSerial = raw.meterSerial.trim().toUpperCase()
  if (!meterSerial) errors.push('meter_serial is required')

  let dialDigits = 0
  const dialRaw = raw.dialDigits.trim()
  if (!dialRaw) {
    errors.push('dial_digits is required')
  } else if (!/^[1-9]$/.test(dialRaw)) {
    errors.push('dial_digits must be an integer from 1 to 9')
  } else {
    dialDigits = Number(dialRaw)
  }

  if (openingReadingM3 && dialDigits >= 1 && dialDigits <= 9) {
    try {
      assertFitsDials(openingReadingM3, dialDigits, 'opening_reading_m3')
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'opening_reading_m3 does not fit dials')
    }
  }

  let installationDate: string | null = null
  if (raw.installationDate && raw.installationDate.trim()) {
    installationDate = raw.installationDate.trim()
    if (!isValidCalendarDate(installationDate)) {
      errors.push('installation_date must be a valid YYYY-MM-DD date')
    }
  } else if (openingBalanceDate && isValidCalendarDate(openingBalanceDate)) {
    installationDate = openingBalanceDate
    warnings.push('installation_date defaulted to opening_balance_date')
  }

  const meterMake = raw.meterMake?.trim() || null
  const meterModel = raw.meterModel?.trim() || null

  return {
    rowNo: raw.rowNo,
    accountNumber,
    customerName,
    phone,
    email,
    address,
    tariffCategory,
    openingBalanceDate,
    openingReadingM3,
    openingBalanceKes,
    meterSerial,
    dialDigits,
    meterMake,
    meterModel,
    installationDate,
    errors,
    warnings,
  }
}

export function applyInBatchDuplicateErrors(rows: NormalizedAccountImportRow[]): void {
  const accounts = new Map<string, number>()
  const meters = new Map<string, number>()
  const phones = new Map<string, number>()

  for (const row of rows) {
    if (row.accountNumber && ACCOUNT_NUMBER_RE.test(row.accountNumber)) {
      const prior = accounts.get(row.accountNumber)
      if (prior !== undefined) {
        row.errors.push(`duplicate account_number in batch (also row ${prior})`)
      } else {
        accounts.set(row.accountNumber, row.rowNo)
      }
    }
    if (row.meterSerial) {
      const prior = meters.get(row.meterSerial)
      if (prior !== undefined) {
        row.errors.push(`duplicate meter_serial in batch (also row ${prior})`)
      } else {
        meters.set(row.meterSerial, row.rowNo)
      }
    }
    if (row.phone) {
      const prior = phones.get(row.phone)
      if (prior !== undefined) {
        row.warnings.push(`duplicate phone in batch (also row ${prior}); allowed but unusual`)
      } else {
        phones.set(row.phone, row.rowNo)
      }
    }
  }
}

export function computeOpeningTotals(rows: NormalizedAccountImportRow[]): AccountImportTotals {
  let debit = 0n
  let credit = 0n
  for (const row of rows) {
    if (row.errors.length > 0) continue
    const cents = parseLedgerMoney(row.openingBalanceKes, 'opening_balance_kes', { allowZero: true })
    if (cents > 0n) debit += cents
    else if (cents < 0n) credit += cents
  }
  return {
    debit_opening_balance_kes: formatLedgerMoney(debit),
    credit_opening_balance_kes: formatLedgerMoney(credit),
    net_opening_balance_kes: formatLedgerMoney(debit + credit),
  }
}

export function normalizedFields(row: NormalizedAccountImportRow): Record<string, string | null> {
  return {
    account_number: row.accountNumber || null,
    customer_name: row.customerName || null,
    phone: row.phone || null,
    email: row.email,
    address: row.address || null,
    tariff_category: row.tariffCategory,
    opening_balance_date: row.openingBalanceDate || null,
    opening_reading_m3: row.openingReadingM3 || null,
    opening_balance_kes: row.openingBalanceKes,
    meter_serial: row.meterSerial || null,
    dial_digits: row.dialDigits > 0 ? String(row.dialDigits) : null,
    meter_make: row.meterMake,
    meter_model: row.meterModel,
    installation_date: row.installationDate,
  }
}

/**
 * Opening MeterReading.round_date: automatic 25th when T is in 22–28;
 * otherwise the previous calendar month's 25th (seed / B2.01 convention).
 */
export function openingReadingRoundDate(openingBalanceDate: string): string {
  const day = Number(openingBalanceDate.slice(8, 10))
  const year = Number(openingBalanceDate.slice(0, 4))
  const month = Number(openingBalanceDate.slice(5, 7))
  if (day >= 22 && day <= 28) {
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-25`
  }
  let y = year
  let m = month - 1
  if (m < 1) {
    m = 12
    y -= 1
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-25`
}

/** posted_at for OPENING_BALANCE / credited_at semantics: start of T in Africa/Nairobi. */
export function openingPostedAt(openingBalanceDate: string): string {
  return `${openingBalanceDate}T00:00:00+03:00`
}
