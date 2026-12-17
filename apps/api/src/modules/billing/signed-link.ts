/**
 * Signed bill-link tokens (B2.08 / §9.1).
 *
 * HMAC-SHA256 over `invoiceId.expiryUnix`, verified with constant-time compare.
 * Default TTL is 30 days from AsOfClock.now(). Token is opaque path-safe base64url.
 */

import { timingSafeEqualString } from '../payments/timing-safe'

export const DEFAULT_INVOICE_LINK_TTL_SECONDS = 30 * 24 * 60 * 60

export type SignedLinkClaims = {
  invoiceId: string
  expiresAtUnix: number
}

export type VerifySignedLinkResult =
  | { ok: true; claims: SignedLinkClaims }
  | { ok: false; reason: 'malformed' | 'tampered' | 'expired' }

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(text: string): Uint8Array | null {
  try {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/')
    const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4))
    const binary = atob(padded + pad)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    utf8(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, utf8(message))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function payloadOf(claims: SignedLinkClaims): string {
  return `${claims.invoiceId}.${claims.expiresAtUnix}`
}

/** Create a path-safe signed token (no secrets in the return value beyond the HMAC). */
export async function signInvoiceLinkToken(
  secret: string,
  invoiceId: string,
  now: Date,
  ttlSeconds: number = DEFAULT_INVOICE_LINK_TTL_SECONDS,
): Promise<{ token: string; claims: SignedLinkClaims }> {
  if (!secret.trim()) {
    throw new Error('INVOICE_LINK_SECRET is required to sign bill links')
  }
  if (!UUID_RE.test(invoiceId)) {
    throw new Error('invoiceId must be a UUID')
  }
  const expiresAtUnix = Math.floor(now.getTime() / 1000) + Math.max(1, Math.floor(ttlSeconds))
  const claims: SignedLinkClaims = { invoiceId, expiresAtUnix }
  const payload = payloadOf(claims)
  const sig = await hmacSha256Hex(secret, payload)
  const token = toBase64Url(utf8(`${payload}.${sig}`))
  return { token, claims }
}

export async function verifyInvoiceLinkToken(
  secret: string,
  token: string,
  now: Date,
): Promise<VerifySignedLinkResult> {
  if (!secret.trim() || !token || token.length < 16) {
    return { ok: false, reason: 'malformed' }
  }
  const raw = fromBase64Url(token)
  if (!raw) return { ok: false, reason: 'malformed' }
  let decoded: string
  try {
    decoded = new TextDecoder().decode(raw)
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  const parts = decoded.split('.')
  if (parts.length !== 3) return { ok: false, reason: 'malformed' }
  const [invoiceId, expRaw, providedSig] = parts
  if (!invoiceId || !expRaw || !providedSig) return { ok: false, reason: 'malformed' }
  if (!UUID_RE.test(invoiceId)) return { ok: false, reason: 'malformed' }
  if (!/^\d{10,12}$/.test(expRaw)) return { ok: false, reason: 'malformed' }
  if (!/^[0-9a-f]{64}$/i.test(providedSig)) return { ok: false, reason: 'malformed' }

  const expiresAtUnix = Number(expRaw)
  const payload = `${invoiceId}.${expiresAtUnix}`
  const expectedSig = await hmacSha256Hex(secret, payload)
  if (!timingSafeEqualString(expectedSig.toLowerCase(), providedSig.toLowerCase())) {
    return { ok: false, reason: 'tampered' }
  }

  const nowUnix = Math.floor(now.getTime() / 1000)
  if (nowUnix >= expiresAtUnix) {
    return { ok: false, reason: 'expired', }
  }

  return { ok: true, claims: { invoiceId, expiresAtUnix } }
}

export function signedLinkUrl(publicBaseUrl: string, token: string): string {
  const base = publicBaseUrl.replace(/\/+$/, '')
  return `${base}/s/${token}`
}

export function resolveInvoiceLinkTtlSeconds(raw: string | undefined): number {
  if (!raw?.trim()) return DEFAULT_INVOICE_LINK_TTL_SECONDS
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 60) return DEFAULT_INVOICE_LINK_TTL_SECONDS
  return Math.floor(n)
}
