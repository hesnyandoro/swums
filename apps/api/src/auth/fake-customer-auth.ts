import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  type JSONWebKeySet,
} from 'jose'
import type { ActiveCustomerLink, CustomerAuth, CustomerLinkLookup, VerifiedCustomerToken } from './customer-auth'

export const FAKE_SUPABASE_ISSUER = 'https://test-swums.supabase.co/auth/v1'
export const FAKE_ACCESS_ISSUER = 'https://swums-test.cloudflareaccess.com'
export const FAKE_ACCESS_AUD = 'test-access-aud-not-for-production'

export interface FakeCustomerRecord {
  subject: string
  verified_phone: string
  /** When set, mintToken embeds this iat (whole seconds). */
  iat?: number
}

/**
 * Deterministic CustomerAuth for unit/integration tests and CI.
 * Ephemeral ES256 keys generated in memory — never a real Supabase secret.
 */
export class FakeCustomerAuth implements CustomerAuth {
  readonly issuer = FAKE_SUPABASE_ISSUER
  readonly audience = 'authenticated'
  private privateKey!: CryptoKey
  private publicJwk!: JSONWebKeySet
  private ready: Promise<void>
  /** Override map for pure unit tests that skip cryptography. */
  private readonly overrides = new Map<string, VerifiedCustomerToken>()

  constructor() {
    this.ready = this.init()
  }

  private async init(): Promise<void> {
    const { privateKey, publicKey } = await generateKeyPair('ES256')
    this.privateKey = privateKey
    const jwk = await exportJWK(publicKey)
    jwk.kid = 'fake-customer-test-key'
    jwk.alg = 'ES256'
    jwk.use = 'sig'
    this.publicJwk = { keys: [jwk] }
  }

  async jwks(): Promise<JSONWebKeySet> {
    await this.ready
    return this.publicJwk
  }

  async mintToken(record: FakeCustomerRecord): Promise<string> {
    await this.ready
    const iat = record.iat ?? Math.floor(Date.now() / 1000)
    return new SignJWT({
      phone: record.verified_phone,
      role: 'authenticated',
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'fake-customer-test-key' })
      .setSubject(record.subject)
      .setIssuer(this.issuer)
      .setAudience(this.audience)
      .setIssuedAt(iat)
      .setExpirationTime(iat + 3600)
      .sign(this.privateKey)
  }

  /** Register a pre-built token without cryptographic verification (pure unit tests). */
  register(token: string, verified: VerifiedCustomerToken): void {
    this.overrides.set(token, verified)
  }

  async verify(token: string): Promise<VerifiedCustomerToken | null> {
    await this.ready
    const override = this.overrides.get(token)
    if (override) return override

    try {
      const getKey = createLocalJWKSet(this.publicJwk)
      const { payload } = await jwtVerify(token, getKey, {
        issuer: this.issuer,
        audience: this.audience,
        algorithms: ['ES256'],
      })
      if (typeof payload.sub !== 'string' || typeof payload.iat !== 'number' || typeof payload.iss !== 'string') {
        return null
      }
      const phone = typeof payload.phone === 'string' ? payload.phone : null
      if (!phone) return null
      return {
        subject: payload.sub,
        verified_phone: phone,
        iat: payload.iat,
        issuer: payload.iss,
        audience: payload.aud ?? this.audience,
      }
    } catch {
      return null
    }
  }
}

/** In-memory active-link table for portal middleware tests (no Postgres). */
export class FakeCustomerLinkLookup implements CustomerLinkLookup {
  private readonly links = new Map<string, ActiveCustomerLink>()

  set(subject: string, link: ActiveCustomerLink): void {
    this.links.set(subject, link)
  }

  clear(subject: string): void {
    this.links.delete(subject)
  }

  async findActiveBySubject(subject: string): Promise<ActiveCustomerLink | null> {
    return this.links.get(subject) ?? null
  }
}

export interface FakeAccessIdentity {
  email: string
  sub?: string
  /** Whole-second iat; defaults to now. */
  iat?: number
}

/**
 * Ephemeral Access JWT signer/verifier for staff middleware tests.
 * Keys are generated in memory; never a real Cloudflare Access secret.
 */
export class FakeAccessAuth {
  readonly issuer = FAKE_ACCESS_ISSUER
  readonly audience = FAKE_ACCESS_AUD
  private privateKey!: CryptoKey
  private publicJwk!: JSONWebKeySet
  private ready: Promise<void>

  constructor() {
    this.ready = this.init()
  }

  private async init(): Promise<void> {
    const { privateKey, publicKey } = await generateKeyPair('RS256')
    this.privateKey = privateKey
    const jwk = await exportJWK(publicKey)
    jwk.kid = 'fake-access-test-key'
    jwk.alg = 'RS256'
    jwk.use = 'sig'
    this.publicJwk = { keys: [jwk] }
  }

  async jwks(): Promise<JSONWebKeySet> {
    await this.ready
    return this.publicJwk
  }

  async mintToken(identity: FakeAccessIdentity): Promise<string> {
    await this.ready
    const iat = identity.iat ?? Math.floor(Date.now() / 1000)
    return new SignJWT({ email: identity.email.toLowerCase() })
      .setProtectedHeader({ alg: 'RS256', kid: 'fake-access-test-key' })
      .setSubject(identity.sub ?? `access|${identity.email.toLowerCase()}`)
      .setIssuer(this.issuer)
      .setAudience(this.audience)
      .setIssuedAt(iat)
      .setExpirationTime(iat + 3600)
      .sign(this.privateKey)
  }
}
