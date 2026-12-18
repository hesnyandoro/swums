/**
 * Server-side plain CSV for admin report downloads (B3.02 / spec §2.2).
 * RFC 4180 quoting plus spreadsheet formula-injection neutralization
 * for cells that start with =, +, -, @, or a leading tab.
 */

/** Quote fields that contain a comma, quote, or line break, and neutralize formulas. */
export function escapeCsvField(value: string): string {
  let safe = value
  if (/^[=+\-@\t]/.test(safe)) safe = `'${safe}`
  if (/[",\n\r]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`
  return safe
}

export function toCsv(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  return [headers, ...rows].map((row) => row.map((cell) => escapeCsvField(cell)).join(',')).join('\r\n')
}

export function reportToCsv(
  columns: readonly { key: string; label: string }[],
  rows: readonly Record<string, string | null>[],
): string {
  const headers = columns.map((c) => c.label)
  const body = rows.map((row) => columns.map((c) => row[c.key] ?? ''))
  return toCsv(headers, body)
}

export function csvFilename(reportId: string, asOfDate: string): string {
  const safe = reportId.replace(/[^a-z0-9-]+/gi, '-')
  return `${safe}_${asOfDate}.csv`
}
