/**
 * CustomerAuth adapter (spec §9.1): verify a resident access token without
 * coupling billing tables to Supabase. Production uses Supabase JWKS (or the
 * legacy HS256 secret); test and CI use {@link FakeCustomerAuth}.
 */
export interface VerifiedCustomerToken {
  subject: string
  verified_phone: string
  /** JWT iat in whole seconds. Required for the INV-16 linked_at check. */
  iat: number
  /** Issuer claim; used for INV-17 cross-token detection. */
  issuer: string
  audience: string | string[]
}

export interface CustomerAuth {
  verify(token: string): Promise<VerifiedCustomerToken | null>
}

/** Active CustomerIdentity row as needed by portal middleware (B3.01 owns the table). */
export interface ActiveCustomerLink {
  customer_id: string
  verified_phone: string
  /** Customer's current phone; must equal verified_phone on every /portal/* call. */
  customer_phone: string
  linked_at: Date
}

export interface CustomerLinkLookup {
  findActiveBySubject(subject: string): Promise<ActiveCustomerLink | null>
}
