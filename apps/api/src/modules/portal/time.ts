/** ISO-8601 with offset; keeps sub-second precision for linked_at (INV-16). */
export function formatPortalTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid timestamp: ${String(value)}`)
  }
  return date.toISOString()
}

export function toDateOnly(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10)
  return value.toISOString().slice(0, 10)
}

export function toWholeShillings(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed.includes('.')) return trimmed
  return trimmed.split('.')[0] ?? trimmed
}

export function toLedgerMoneyDisplay(raw: string): string {
  const n = Number.parseFloat(raw)
  if (!Number.isFinite(n)) return '0.00'
  return n.toFixed(2)
}
