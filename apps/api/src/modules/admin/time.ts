/** Shared timestamp / date helpers for B3.03 admin services (no bare Date in callers). */

export function formatTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid timestamp: ${String(value)}`)
  }
  return date.toISOString().replace(/\.000Z$/, 'Z')
}

export function formatDateOnly(value: Date | string): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    return value.slice(0, 10)
  }
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid date: ${String(value)}`)
  }
  return date.toISOString().slice(0, 10)
}

export function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url')
}

export function decodeCursor(cursor: string): { createdAt: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      createdAt?: string
      id?: string
    }
    if (!parsed.createdAt || !parsed.id) throw new Error('bad cursor')
    return { createdAt: parsed.createdAt, id: parsed.id }
  } catch (cause) {
    throw new Error('Invalid pagination cursor', { cause })
  }
}
