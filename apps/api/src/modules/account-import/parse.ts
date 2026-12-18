/**
 * Parse account-import CSV or structured JSON rows (B3.04).
 * Header aliases cover the template and the richer cut-over columns.
 */

import { splitCsvLine } from '../reconciliation/csv'
import type { AccountImportRawRow } from './types'
import { AccountImportError } from './types'

const HEADER_ALIASES: Record<keyof Omit<AccountImportRawRow, 'rowNo'>, string[]> = {
  accountNumber: ['account_number', 'account number', 'account', 'acc_no', 'accno'],
  customerName: ['customer_name', 'customer_name', 'name', 'customer', 'customer name'],
  phone: ['phone', 'mobile', 'msisdn', 'telephone'],
  email: ['email', 'e-mail'],
  address: ['address', 'property', 'property_address', 'unit', 'house'],
  tariffCategory: ['tariff_category', 'tariff', 'customer_category', 'category'],
  openingBalanceDate: ['opening_balance_date', 'opening_date', 't', 'as_of', 'as_of_date'],
  openingReadingM3: [
    'opening_reading_m3',
    'initial_reading_m3',
    'opening_reading',
    'initial_reading',
    'reading_m3',
  ],
  openingBalanceKes: ['opening_balance_kes', 'opening_balance', 'balance_kes', 'opening_kes'],
  meterSerial: ['meter_serial', 'serial_number', 'meter_serial_number', 'serial'],
  dialDigits: ['dial_digits', 'dials', 'digits'],
  meterMake: ['meter_make', 'make'],
  meterModel: ['meter_model', 'model'],
  installationDate: ['installation_date', 'installed_on', 'meter_installation_date'],
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function indexOfAlias(header: string[], aliases: string[]): number {
  const wanted = new Set(aliases.map(normalizeHeader))
  return header.findIndex((h) => wanted.has(normalizeHeader(h)))
}

function cell(cols: string[], idx: number): string {
  if (idx < 0) return ''
  return (cols[idx] ?? '').trim()
}

function emptyToNull(value: string): string | null {
  return value === '' ? null : value
}

/** Stable canonical CSV for hashing: UTF-8, LF, no BOM, trimmed trailing blank lines. */
export function normalizeBatchText(csv: string): string {
  return csv.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
}

export function parseAccountImportCsv(csv: string): AccountImportRawRow[] {
  const text = normalizeBatchText(csv)
  if (!text) {
    throw new AccountImportError('VALIDATION_FAILED', 'CSV is empty')
  }
  const lines = text.split('\n').filter((line) => line.trim().length > 0)
  if (lines.length < 2) {
    throw new AccountImportError('VALIDATION_FAILED', 'CSV must include a header and at least one data row')
  }

  const header = splitCsvLine(lines[0]!).map(normalizeHeader)
  const idxs = {
    accountNumber: indexOfAlias(header, HEADER_ALIASES.accountNumber),
    customerName: indexOfAlias(header, HEADER_ALIASES.customerName),
    phone: indexOfAlias(header, HEADER_ALIASES.phone),
    email: indexOfAlias(header, HEADER_ALIASES.email),
    address: indexOfAlias(header, HEADER_ALIASES.address),
    tariffCategory: indexOfAlias(header, HEADER_ALIASES.tariffCategory),
    openingBalanceDate: indexOfAlias(header, HEADER_ALIASES.openingBalanceDate),
    openingReadingM3: indexOfAlias(header, HEADER_ALIASES.openingReadingM3),
    openingBalanceKes: indexOfAlias(header, HEADER_ALIASES.openingBalanceKes),
    meterSerial: indexOfAlias(header, HEADER_ALIASES.meterSerial),
    dialDigits: indexOfAlias(header, HEADER_ALIASES.dialDigits),
    meterMake: indexOfAlias(header, HEADER_ALIASES.meterMake),
    meterModel: indexOfAlias(header, HEADER_ALIASES.meterModel),
    installationDate: indexOfAlias(header, HEADER_ALIASES.installationDate),
  }

  const requiredMissing: string[] = []
  if (idxs.accountNumber < 0) requiredMissing.push('account_number')
  if (idxs.customerName < 0) requiredMissing.push('customer_name')
  if (idxs.phone < 0) requiredMissing.push('phone')
  if (idxs.address < 0) requiredMissing.push('address')
  if (idxs.openingBalanceDate < 0) requiredMissing.push('opening_balance_date')
  if (idxs.openingReadingM3 < 0) requiredMissing.push('opening_reading_m3')
  if (idxs.openingBalanceKes < 0) requiredMissing.push('opening_balance_kes')
  if (idxs.meterSerial < 0) requiredMissing.push('meter_serial')
  if (idxs.dialDigits < 0) requiredMissing.push('dial_digits')
  if (requiredMissing.length > 0) {
    throw new AccountImportError(
      'VALIDATION_FAILED',
      `CSV header missing required columns: ${requiredMissing.join(', ')}`,
    )
  }

  const rows: AccountImportRawRow[] = []
  for (let i = 1; i < lines.length; i += 1) {
    const cols = splitCsvLine(lines[i]!)
    rows.push({
      rowNo: i + 1,
      accountNumber: cell(cols, idxs.accountNumber),
      customerName: cell(cols, idxs.customerName),
      phone: cell(cols, idxs.phone),
      email: emptyToNull(cell(cols, idxs.email)),
      address: cell(cols, idxs.address),
      tariffCategory: emptyToNull(cell(cols, idxs.tariffCategory)),
      openingBalanceDate: cell(cols, idxs.openingBalanceDate),
      openingReadingM3: cell(cols, idxs.openingReadingM3),
      openingBalanceKes: cell(cols, idxs.openingBalanceKes),
      meterSerial: cell(cols, idxs.meterSerial),
      dialDigits: cell(cols, idxs.dialDigits),
      meterMake: emptyToNull(cell(cols, idxs.meterMake)),
      meterModel: emptyToNull(cell(cols, idxs.meterModel)),
      installationDate: emptyToNull(cell(cols, idxs.installationDate)),
    })
  }
  return rows
}

/** Map a JSON contract row (snake_case) into the raw row shape. */
export function rawRowsFromJson(
  rows: Array<{
    account_number: string
    customer_name: string
    phone: string
    email?: string | null
    address: string
    tariff_category?: string | null
    opening_balance_date: string
    opening_reading_m3: string
    opening_balance_kes: string
    meter_serial: string
    dial_digits: number
    meter_make?: string | null
    meter_model?: string | null
    installation_date?: string | null
  }>,
): AccountImportRawRow[] {
  return rows.map((row, index) => ({
    rowNo: index + 1,
    accountNumber: row.account_number,
    customerName: row.customer_name,
    phone: row.phone,
    email: row.email ?? null,
    address: row.address,
    tariffCategory: row.tariff_category ?? null,
    openingBalanceDate: row.opening_balance_date,
    openingReadingM3: row.opening_reading_m3,
    openingBalanceKes: String(row.opening_balance_kes),
    meterSerial: row.meter_serial,
    dialDigits: String(row.dial_digits),
    meterMake: row.meter_make ?? null,
    meterModel: row.meter_model ?? null,
    installationDate: row.installation_date ?? null,
  }))
}

/** Canonical JSON text for hashing structured row batches. */
export function canonicalizeRowsForHash(rows: AccountImportRawRow[]): string {
  const payload = rows.map((row) => ({
    account_number: row.accountNumber.trim().toUpperCase(),
    customer_name: row.customerName.trim(),
    phone: row.phone.trim(),
    email: row.email?.trim() || null,
    address: row.address.trim(),
    tariff_category: (row.tariffCategory ?? 'DOMESTIC').trim().toUpperCase(),
    opening_balance_date: row.openingBalanceDate.trim(),
    opening_reading_m3: row.openingReadingM3.trim(),
    opening_balance_kes: row.openingBalanceKes.trim(),
    meter_serial: row.meterSerial.trim().toUpperCase(),
    dial_digits: row.dialDigits.trim(),
    meter_make: row.meterMake?.trim() || null,
    meter_model: row.meterModel?.trim() || null,
    installation_date: row.installationDate?.trim() || null,
  }))
  return JSON.stringify(payload)
}
