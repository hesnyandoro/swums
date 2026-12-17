/**
 * INV-03 inbox retry schedule (spec §5.3):
 * 1, 2, 5, 10, 30 minutes, then hourly (~four days at max_retries 100).
 * `attempts` is the Cloudflare delivery count for this try (1 on first delivery).
 */
export const INBOX_RETRY_DELAY_SECONDS = [60, 120, 300, 600, 1800] as const
export const INBOX_RETRY_HOURLY_SECONDS = 3600

export function inboxRetryDelaySeconds(attempts: number): number {
  const index = Math.max(0, Math.floor(attempts) - 1)
  if (index < INBOX_RETRY_DELAY_SECONDS.length) {
    return INBOX_RETRY_DELAY_SECONDS[index]!
  }
  return INBOX_RETRY_HOURLY_SECONDS
}
