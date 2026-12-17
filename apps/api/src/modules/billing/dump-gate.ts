/**
 * Billing post dump-gate (spec §7.3, §10, INV-18).
 *
 * Posting is blocked unless R2 holds a verified database dump marker from the
 * last 2 hours, or the admin overrides with a non-empty audited reason.
 *
 * Marker convention (OBJECTS bucket until B1.09 lands a dedicated backup bucket):
 *   dumps/verified/<ISO-8601-UTC-Z>.json
 * customMetadata.verified_at (ISO-Z) wins when present; otherwise the key stamp is used.
 */

export const DUMP_MARKER_PREFIX = 'dumps/verified/'
export const DUMP_MAX_AGE_MS = 2 * 60 * 60 * 1000
export const DUMP_FUTURE_SKEW_MS = 5 * 60 * 1000

const STAMP_IN_KEY = /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)/

export type VerifiedDumpMarker = {
  key: string
  verifiedAt: Date
  ageMs: number
}

export type DumpGateResult =
  | { ok: true; marker: VerifiedDumpMarker }
  | { ok: false; reason: string }

function parseStamp(raw: string): Date | null {
  const trimmed = raw.trim()
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(trimmed)) {
    return null
  }
  const parsed = new Date(trimmed)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function stampFromKey(key: string): Date | null {
  const match = STAMP_IN_KEY.exec(key)
  return match?.[1] ? parseStamp(match[1]) : null
}

/**
 * Build the canonical marker key for a verified dump instant.
 * Tests and the (future) backup job write this object after a successful dump.
 */
export function verifiedDumpMarkerKey(verifiedAt: Date): string {
  return `${DUMP_MARKER_PREFIX}${verifiedAt.toISOString().replace(/\.\d{3}Z$/, 'Z')}.json`
}

export async function putVerifiedDumpMarker(
  bucket: R2Bucket,
  verifiedAt: Date,
  body: Record<string, unknown> = {},
): Promise<string> {
  const key = verifiedDumpMarkerKey(verifiedAt)
  const iso = verifiedAt.toISOString().replace(/\.\d{3}Z$/, 'Z')
  await bucket.put(key, JSON.stringify({ verified_at: iso, ...body }), {
    customMetadata: { verified_at: iso, verified: 'true' },
    httpMetadata: { contentType: 'application/json' },
  })
  return key
}

/**
 * True when R2 holds at least one verified dump marker within the 2-hour window.
 */
export async function checkDumpGate(bucket: R2Bucket, now: Date = new Date()): Promise<DumpGateResult> {
  const listed = await bucket.list({ prefix: DUMP_MARKER_PREFIX })
  let best: VerifiedDumpMarker | null = null

  for (const object of listed.objects) {
    const metaStamp = object.customMetadata?.verified_at
      ? parseStamp(object.customMetadata.verified_at)
      : null
    const keyStamp = stampFromKey(object.key)
    const verifiedAt = metaStamp ?? keyStamp
    if (!verifiedAt) continue

    const ageMs = now.getTime() - verifiedAt.getTime()
    if (ageMs > DUMP_MAX_AGE_MS || ageMs < -DUMP_FUTURE_SKEW_MS) continue

    if (!best || verifiedAt.getTime() > best.verifiedAt.getTime()) {
      best = { key: object.key, verifiedAt, ageMs }
    }
  }

  if (!best) {
    return {
      ok: false,
      reason:
        'No verified database dump marker in R2 from the last 2 hours. Upload a dump or pass dump_override_reason.',
    }
  }
  return { ok: true, marker: best }
}
