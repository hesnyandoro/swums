/**
 * Kenyan MSISDN normalisation for STK Push initiate (B1.16 / Decision D6).
 * Accepts 07…, 01…, 254…, +254… and returns canonical +254[17]XXXXXXXX
 * matching payment_intents.phone CHECK (spec §4).
 */

export class InvalidKenyaMsisdnError extends Error {
  readonly code = 'VALIDATION_FAILED' as const

  constructor(message: string) {
    super(message)
    this.name = 'InvalidKenyaMsisdnError'
  }
}

const CANONICAL = /^\+254[17][0-9]{8}$/

/**
 * Normalize a Kenya mobile number to +2547XXXXXXXX or +2541XXXXXXXX.
 * Rejects landlines, short codes, and non-Kenya country codes.
 */
export function normalizeKenyaMsisdn(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) {
    throw new InvalidKenyaMsisdnError('phone is required')
  }

  let digits = trimmed.replace(/\D/g, '')
  if (digits.startsWith('254') && digits.length === 12) {
    // already 254XXXXXXXXX
  } else if (digits.startsWith('0') && digits.length === 10) {
    digits = `254${digits.slice(1)}`
  } else if (digits.length === 9 && (digits.startsWith('7') || digits.startsWith('1'))) {
    digits = `254${digits}`
  } else {
    throw new InvalidKenyaMsisdnError(
      'phone must be a Kenyan mobile number (07…, 01…, 254…, or +254…)',
    )
  }

  const canonical = `+${digits}`
  if (!CANONICAL.test(canonical)) {
    throw new InvalidKenyaMsisdnError(
      'phone must be a Kenyan Safaricom/Airtel mobile (+2547… or +2541…)',
    )
  }
  return canonical
}

/** Digits-only 254… form used when calling Daraja PartyA / PhoneNumber. */
export function kenyaMsisdnToDaraja(phoneE164: string): string {
  const canonical = normalizeKenyaMsisdn(phoneE164)
  return canonical.slice(1) // drop leading +
}

export function isCanonicalKenyaMsisdn(value: string): boolean {
  return CANONICAL.test(value)
}
