import type { PaymentIntent } from '@swums/api-contract'

/**
 * What the resident sees for an STK intent (spec §5.3).
 * "Confirmed" only when the intent carries a payment_id.
 * SUCCESS, or a confirmed display, without one is still "confirming".
 */
export type StkView = 'PENDING' | 'CONFIRMING' | 'CONFIRMED' | 'CANCELLED' | 'FAILED' | 'EXPIRED'

export function presentIntent(
  intent: Pick<PaymentIntent, 'display' | 'status' | 'payment_id'>,
): StkView {
  if (intent.payment_id) return 'CONFIRMED'
  if (intent.status === 'SUCCESS' || intent.display === 'CONFIRMING' || intent.display === 'CONFIRMED') {
    return 'CONFIRMING'
  }
  if (intent.display === 'CANCELLED' || intent.status === 'CANCELLED') return 'CANCELLED'
  if (intent.display === 'FAILED' || intent.status === 'FAILED') return 'FAILED'
  if (intent.display === 'EXPIRED' || intent.status === 'EXPIRED') return 'EXPIRED'
  return 'PENDING'
}
