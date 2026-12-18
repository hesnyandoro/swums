/**
 * R2 dead-letter cleanup (B2.10 / INV-04, spec §5.1).
 *
 * Deletes only handled dead-letter objects that have a matching
 * `dead-letter-handled/` marker AND are older than the retention window
 * (~12 months, default 365 days before AsOfClock.now()). Removes both the
 * object and its marker. Never touches unhandled objects, regardless of age.
 *
 * R2 only — must succeed with Postgres stubbed down / throwing.
 */

import type { Clock } from '../../clock'
import {
  DEAD_LETTER_HANDLED_PREFIX,
  DEAD_LETTER_PREFIX,
  deadLetterHandledR2Key,
  parseDeadLetterKey,
  readHandledMarker,
} from '../payments/dead-letters'
import {
  alertDeadLetterOps,
  type AlertDispatcher,
} from '../notifications/alerts'

/** Default retention: ~12 months (spec §5.1). */
export const DEAD_LETTER_RETENTION_DAYS = 365

/** Alert when open (unhandled) dead letters meet or exceed this count. */
export const OPEN_DEAD_LETTER_ALERT_THRESHOLD = 1

export type DeadLetterCleanupResult = {
  scanned: number
  deleted: number
  skippedUnhandled: number
  skippedTooYoung: number
  openCount: number
  errors: string[]
}

export type DeadLetterCleanupDeps = {
  clock: Clock
  objects: R2Bucket
  /** Retention window in days before clock.now(). Default 365. */
  retentionDays?: number
  alerts?: AlertDispatcher
  /** Open-letter count that triggers an ops alert. Default 1 (any open item). */
  openThreshold?: number
}

function daysToMs(days: number): number {
  return days * 24 * 60 * 60 * 1000
}

async function listAllKeys(objects: R2Bucket, prefix: string): Promise<
  { key: string; uploaded: Date }[]
> {
  const out: { key: string; uploaded: Date }[] = []
  let cursor: string | undefined
  for (;;) {
    const page = await objects.list({ prefix, cursor, limit: 1000 })
    for (const object of page.objects) {
      out.push({ key: object.key, uploaded: object.uploaded })
    }
    if (!page.truncated) break
    cursor = page.cursor
    if (!cursor) break
  }
  return out
}

/**
 * INV-04 cleanup: R2 only. Deletes handled objects (and their markers) older
 * than the retention window. Never deletes an object without a marker.
 */
export async function cleanupHandledDeadLetters(
  deps: DeadLetterCleanupDeps,
): Promise<DeadLetterCleanupResult> {
  const retentionDays = deps.retentionDays ?? DEAD_LETTER_RETENTION_DAYS
  const openThreshold = deps.openThreshold ?? OPEN_DEAD_LETTER_ALERT_THRESHOLD
  const cutoff = new Date(deps.clock.now().getTime() - daysToMs(retentionDays))

  const result: DeadLetterCleanupResult = {
    scanned: 0,
    deleted: 0,
    skippedUnhandled: 0,
    skippedTooYoung: 0,
    openCount: 0,
    errors: [],
  }

  try {
    const deadLetters = await listAllKeys(deps.objects, DEAD_LETTER_PREFIX)
    // Also list markers so openCount is accurate even if a dead-letter page is empty.
    const markers = await listAllKeys(deps.objects, DEAD_LETTER_HANDLED_PREFIX)
    const markerRelative = new Set(
      markers.map((m) => m.key.slice(DEAD_LETTER_HANDLED_PREFIX.length)),
    )

    for (const object of deadLetters) {
      if (!object.key.endsWith('.json')) continue
      if (!parseDeadLetterKey(object.key)) continue
      result.scanned += 1

      const relative = object.key.slice(DEAD_LETTER_PREFIX.length)
      const hasMarker = markerRelative.has(relative)
      // Double-check via read so a listing race still refuses unhandled deletes.
      const marker = hasMarker ? await readHandledMarker(deps.objects, object.key) : null

      if (!marker) {
        result.skippedUnhandled += 1
        result.openCount += 1
        continue
      }

      if (object.uploaded.getTime() > cutoff.getTime()) {
        result.skippedTooYoung += 1
        continue
      }

      try {
        const markerKey = deadLetterHandledR2Key(object.key)
        await deps.objects.delete(object.key)
        await deps.objects.delete(markerKey)
        result.deleted += 1
      } catch (error) {
        const message = error instanceof Error ? error.message : 'delete_failed'
        result.errors.push(`${object.key}: ${message}`)
      }
    }

    if (result.errors.length > 0) {
      alertDeadLetterOps(deps.alerts, {
        reason: 'cleanup_error',
        message: `Dead-letter cleanup errors (${result.errors.length}): ${result.errors.slice(0, 3).join('; ')}`,
        openCount: result.openCount,
        cleanedCount: result.deleted,
      })
    }

    if (result.openCount >= openThreshold) {
      alertDeadLetterOps(deps.alerts, {
        reason: 'open_threshold',
        message: `${result.openCount} open dead-letter object(s) have no handled marker (threshold ${openThreshold}).`,
        openCount: result.openCount,
        cleanedCount: result.deleted,
      })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'cleanup_failed'
    result.errors.push(message)
    alertDeadLetterOps(deps.alerts, {
      reason: 'cleanup_error',
      message: `Dead-letter cleanup failed: ${message}`,
      openCount: result.openCount,
      cleanedCount: result.deleted,
    })
  }

  return result
}
