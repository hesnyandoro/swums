/**
 * Standard Webhooks signature verification for Supabase Auth hooks (spec §9.1).
 * Verifies webhook-id / webhook-timestamp / webhook-signature against the
 * Worker secret (never hardcoded). Uses Web Crypto so the same path runs in
 * Workers and in Node tests under nodejs_compat.
 */

import { timingSafeEqualString } from '../payments/timing-safe'

const DEFAULT_TOLERANCE_SECONDS = 5 * 60

export type WebhookHeaders = {
  id?: string | null
  timestamp?: string | null
  signature?: string | null
}

export class WebhookVerificationError extends Error {
  readonly code = 'UNAUTHENTICATED' as const

  constructor(message: string) {
    super(message)
    this.name = 'WebhookVerificationError'
  }
}

/**
 * Accepts `v1,whsec_<base64>` (Supabase dashboard form) or a bare `whsec_…`
 * / raw base64 secret. Returns the decoded HMAC key bytes.
 */
export function decodeWebhookSecret(secret: string): Uint8Array {
  const trimmed = secret.trim()
  if (!trimmed) {
    throw new WebhookVerificationError('Hook secret is not configured')
  }
  let material = trimmed
  if (material.startsWith('v1,')) {
    material = material.slice(3)
  }
  if (material.startsWith('whsec_')) {
    material = material.slice('whsec_'.length)
  }
  try {
    const binary = atob(material)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  } catch {
    throw new WebhookVerificationError('Hook secret is not valid base64')
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  // Compare via base64 strings with the existing constant-time helper so we
  // do not short-circuit on length in a way that leaks the correct length.
  return timingSafeEqualString(bytesToBase64(a), bytesToBase64(b))
}

/**
 * Verify a Standard Webhooks signed payload.
 * @returns true when authentic; throws {@link WebhookVerificationError} never —
 * callers that want a boolean use this; the throw path is {@link assertWebhookSignature}.
 */
export async function verifyStandardWebhook(options: {
  secret: string
  rawBody: string
  headers: WebhookHeaders
  nowSeconds?: number
  toleranceSeconds?: number
}): Promise<boolean> {
  const id = options.headers.id?.trim()
  const timestamp = options.headers.timestamp?.trim()
  const signatureHeader = options.headers.signature?.trim()
  if (!id || !timestamp || !signatureHeader) return false

  const ts = Number(timestamp)
  if (!Number.isFinite(ts)) return false

  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS
  if (Math.abs(nowSeconds - ts) > tolerance) return false

  let keyBytes: Uint8Array
  try {
    keyBytes = decodeWebhookSecret(options.secret)
  } catch {
    return false
  }

  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signedContent = new TextEncoder().encode(`${id}.${timestamp}.${options.rawBody}`)
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, signedContent))

  const candidates = signatureHeader.split(/\s+/)
  for (const entry of candidates) {
    const [version, value] = entry.split(',', 2)
    if (version !== 'v1' || !value) continue
    try {
      const givenBinary = atob(value)
      const given = new Uint8Array(givenBinary.length)
      for (let i = 0; i < givenBinary.length; i += 1) {
        given[i] = givenBinary.charCodeAt(i)
      }
      if (timingSafeEqualBytes(mac, given)) return true
    } catch {
      // skip malformed candidate
    }
  }
  return false
}

export async function assertWebhookSignature(options: {
  secret: string | undefined
  rawBody: string
  headers: WebhookHeaders
  nowSeconds?: number
}): Promise<void> {
  if (!options.secret?.trim()) {
    throw new WebhookVerificationError('Hook secret is not configured')
  }
  const ok = await verifyStandardWebhook({
    secret: options.secret,
    rawBody: options.rawBody,
    headers: options.headers,
    nowSeconds: options.nowSeconds,
  })
  if (!ok) {
    throw new WebhookVerificationError('Invalid webhook signature')
  }
}

/** Test helper: sign a body the way Supabase Auth does. */
export async function signStandardWebhook(options: {
  secret: string
  msgId: string
  timestampSeconds: number
  rawBody: string
}): Promise<string> {
  const keyBytes = decodeWebhookSecret(options.secret)
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signedContent = new TextEncoder().encode(
    `${options.msgId}.${options.timestampSeconds}.${options.rawBody}`,
  )
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, signedContent))
  return `v1,${bytesToBase64(mac)}`
}

/** Deterministic non-secret for tests only (never used in production config). */
export const TEST_HOOK_SECRET = 'v1,whsec_dGVzdC1ob29rLXNlY3JldC1ub3QtZm9yLXByb2Q='
