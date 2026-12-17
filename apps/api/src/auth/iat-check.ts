/**
 * INV-16 (spec §9.1): the Worker rejects a customer access token only when
 * `iat < floor(epoch_seconds(linked_at)) − 2`.
 *
 * JWT `iat` is whole seconds; `linked_at` has sub-second precision, so a refresh
 * in the same second as linking would otherwise be rejected. The 2-second
 * tolerance is the clock-skew window named in the spec.
 */

/** True when the token must be rejected as stale (TOKEN_STALE). */
export function isCustomerTokenStale(iatSeconds: number, linkedAt: Date): boolean {
  const floorLinkedAt = Math.floor(linkedAt.getTime() / 1000)
  return iatSeconds < floorLinkedAt - 2
}

/** Inverse of {@link isCustomerTokenStale}; kept for call sites that read more naturally this way. */
export function isCustomerTokenFresh(iatSeconds: number, linkedAt: Date): boolean {
  return !isCustomerTokenStale(iatSeconds, linkedAt)
}
