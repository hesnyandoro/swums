import {
  createLocalJWKSet,
  createRemoteJWKSet,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose'
import type { CustomerAuth, VerifiedCustomerToken } from './customer-auth'

export interface SupabaseJwtConfig {
  /** Issuer, typically `https://<ref>.supabase.co/auth/v1`. */
  issuer: string
  /** Audience must be `authenticated` (spec §9.1). */
  audience?: string
  /**
   * JWKS URL or a local key set for tests. Prefer JWKS; the legacy shared secret
   * is the fallback when the project still uses HS256.
   */
  jwks?: URL | JSONWebKeySet
  /** Legacy HS256 secret (Worker secret). Never commit a real value. */
  hs256Secret?: string
}

function phoneFromPayload(payload: JWTPayload): string | null {
  if (typeof payload.phone === 'string' && payload.phone.length > 0) {
    return payload.phone
  }
  const metadata = payload.user_metadata
  if (metadata && typeof metadata === 'object' && 'phone' in metadata) {
    const phone = (metadata as { phone?: unknown }).phone
    if (typeof phone === 'string' && phone.length > 0) {
      return phone
    }
  }
  return null
}

function toVerified(payload: JWTPayload, audience: string): VerifiedCustomerToken | null {
  if (typeof payload.sub !== 'string' || typeof payload.iat !== 'number' || typeof payload.iss !== 'string') {
    return null
  }
  const verified_phone = phoneFromPayload(payload)
  if (!verified_phone) {
    return null
  }
  return {
    subject: payload.sub,
    verified_phone,
    iat: payload.iat,
    issuer: payload.iss,
    audience: payload.aud ?? audience,
  }
}

/**
 * Production Supabase CustomerAuth. Verifies aud=authenticated, issuer, expiry
 * and signature (JWKS or legacy HS256). customer_id never comes from the token.
 */
export function createSupabaseCustomerAuth(config: SupabaseJwtConfig): CustomerAuth {
  const audience = config.audience ?? 'authenticated'
  if (!config.jwks && !config.hs256Secret) {
    throw new Error('SupabaseCustomerAuth needs jwks or hs256Secret')
  }

  const jwksKey: JWTVerifyGetKey | null =
    config.jwks instanceof URL
      ? createRemoteJWKSet(config.jwks)
      : config.jwks
        ? createLocalJWKSet(config.jwks)
        : null
  const hsKey = config.hs256Secret ? new TextEncoder().encode(config.hs256Secret) : null

  return {
    async verify(token: string): Promise<VerifiedCustomerToken | null> {
      if (jwksKey) {
        try {
          const { payload } = await jwtVerify(token, jwksKey, {
            issuer: config.issuer,
            audience,
            algorithms: ['ES256', 'RS256'],
          })
          const verified = toVerified(payload, audience)
          if (verified) return verified
        } catch {
          // Fall through to HS256 when configured.
        }
      }
      if (hsKey) {
        try {
          const { payload } = await jwtVerify(token, hsKey, {
            issuer: config.issuer,
            audience,
            algorithms: ['HS256'],
          })
          return toVerified(payload, audience)
        } catch {
          return null
        }
      }
      return null
    },
  }
}
