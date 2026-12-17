import { createLocalJWKSet, createRemoteJWKSet, jwtVerify, type JWTPayload, type JSONWebKeySet } from 'jose'

export interface AccessJwtClaims {
  email: string
  sub: string
  iss: string
  aud: string | string[]
  exp: number
  iat?: number
}

export interface AccessJwtVerifier {
  verify(token: string): Promise<AccessJwtClaims | null>
}

export interface AccessJwtConfig {
  /** Cloudflare Access application audience (AUD tag). */
  audience: string
  /** Issuer, typically `https://<team>.cloudflareaccess.com`. */
  issuer: string
  /**
   * Team certs URL, or a local JWKS for tests.
   * Production: `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`.
   */
  jwks: URL | JSONWebKeySet
}

function emailFromPayload(payload: JWTPayload): string | null {
  const email = payload.email
  if (typeof email === 'string' && email.includes('@')) {
    return email.toLowerCase()
  }
  return null
}

export function createAccessJwtVerifier(config: AccessJwtConfig): AccessJwtVerifier {
  const getKey =
    config.jwks instanceof URL ? createRemoteJWKSet(config.jwks) : createLocalJWKSet(config.jwks)

  return {
    async verify(token: string): Promise<AccessJwtClaims | null> {
      try {
        const { payload } = await jwtVerify(token, getKey, {
          issuer: config.issuer,
          audience: config.audience,
          algorithms: ['RS256', 'ES256'],
        })
        const email = emailFromPayload(payload)
        if (!email || typeof payload.sub !== 'string' || typeof payload.iss !== 'string') {
          return null
        }
        if (typeof payload.exp !== 'number') {
          return null
        }
        return {
          email,
          sub: payload.sub,
          iss: payload.iss,
          aud: payload.aud ?? config.audience,
          exp: payload.exp,
          iat: typeof payload.iat === 'number' ? payload.iat : undefined,
        }
      } catch {
        return null
      }
    },
  }
}
