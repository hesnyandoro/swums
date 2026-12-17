/**
 * SMS outbox retry schedule (B2.02 / INV-15).
 * Mirrors the mpesa-inbox cadence: 1, 2, 5, 10, 30 minutes, then hourly.
 * `attempts` is the notification.attempt_count after the failed send.
 */
export const SMS_RETRY_DELAY_SECONDS = [60, 120, 300, 600, 1800] as const
export const SMS_RETRY_HOURLY_SECONDS = 3600

/** Default max Africa's Talking send attempts before marking FAILED. */
export const SMS_DEFAULT_MAX_ATTEMPTS = 10

/** Stuck SENDING rows older than this are re-claimable (crash between claim and send). */
export const SMS_SENDING_STALE_MS = 15 * 60 * 1000

/** Receipt sweeper: re-enqueue PENDING RECEIPT after this age. */
export const RECEIPT_SWEEPER_MIN_AGE_MS = 15 * 60 * 1000

/** Receipt sweeper: do not send receipts older than this (spec §5.3). */
export const RECEIPT_SWEEPER_MAX_AGE_MS = 48 * 60 * 60 * 1000

export function smsRetryDelaySeconds(attempts: number): number {
  const index = Math.max(0, Math.floor(attempts) - 1)
  if (index < SMS_RETRY_DELAY_SECONDS.length) {
    return SMS_RETRY_DELAY_SECONDS[index]!
  }
  return SMS_RETRY_HOURLY_SECONDS
}
