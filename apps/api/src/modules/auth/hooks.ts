/**
 * Supabase Auth hook handlers (B2.05 / spec §9.1):
 * - Send SMS: signature → kill switch → active Customer → KV rate limits → SMS
 * - Before User Created: signature → kill switch → active Customer only
 * - Custom Access Token: signature → kill switch → enrich claims (D7 accounts)
 *
 * Staff Cloudflare Access is never gated by RESIDENT_SIGNIN_ENABLED.
 */

import { errorEnvelope, errorStatus } from '@swums/api-contract'
import type { Clock } from '../../clock'
import { SystemClock } from '../../clock'
import {
  enforceOtpRateLimits,
  type RateLimitKv,
} from '../../lib/rate-limit'
import type { CustomerPhoneLookup } from './customers'
import { tryNormalizeKenyaPhone } from './customers'
import { isResidentSignInEnabled } from './resident-signin'
import { SmsSendError, type SmsSender } from './sms'
import {
  assertWebhookSignature,
  WebhookVerificationError,
  type WebhookHeaders,
} from './webhook'

export type HookDeps = {
  sendSmsSecret: string | undefined
  beforeUserCreatedSecret: string | undefined
  customAccessTokenSecret: string | undefined
  residentSignInEnabled: boolean
  customers: CustomerPhoneLookup
  sms: SmsSender
  kv: RateLimitKv
  clock?: Clock
  /** Client IP for OTP rate limits (CF-Connecting-IP / X-Forwarded-For). */
  clientIp?: string
}

export type HookHttpResult = {
  status: number
  body: unknown
  headers?: Record<string, string>
}

function hookError(httpCode: number, message: string): HookHttpResult {
  return {
    status: httpCode,
    body: { error: { http_code: httpCode, message } },
  }
}

function envelope(
  code: 'RATE_LIMITED' | 'SIGNIN_DISABLED' | 'SERVICE_UNAVAILABLE' | 'UNAUTHENTICATED' | 'VALIDATION_FAILED',
  message: string,
  extraHeaders?: Record<string, string>,
): HookHttpResult {
  return {
    status: errorStatus(code),
    body: errorEnvelope(code, message),
    headers: extraHeaders,
  }
}

function webhookHeadersFrom(requestHeaders: Headers): WebhookHeaders {
  return {
    id: requestHeaders.get('webhook-id'),
    timestamp: requestHeaders.get('webhook-timestamp'),
    signature: requestHeaders.get('webhook-signature'),
  }
}

export function resolveClientIp(requestHeaders: Headers): string {
  const cf = requestHeaders.get('cf-connecting-ip')?.trim()
  if (cf) return cf
  const xff = requestHeaders.get('x-forwarded-for')?.split(',')[0]?.trim()
  if (xff) return xff
  return 'unknown'
}

async function requireSignature(
  secret: string | undefined,
  rawBody: string,
  headers: Headers,
  clock: Clock,
): Promise<HookHttpResult | null> {
  try {
    await assertWebhookSignature({
      secret,
      rawBody,
      headers: webhookHeadersFrom(headers),
      nowSeconds: Math.floor(clock.now().getTime() / 1000),
    })
    return null
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      return envelope('UNAUTHENTICATED', error.message)
    }
    throw error
  }
}

function killSwitchOff(): HookHttpResult {
  return envelope(
    'SIGNIN_DISABLED',
    'Resident sign-in is not available',
  )
}

/**
 * POST /hooks/send-sms — Send SMS Hook.
 * Never logs the OTP. Unknown phones answer 400 without revealing registration.
 */
export async function handleSendSmsHook(
  rawBody: string,
  headers: Headers,
  deps: HookDeps,
): Promise<HookHttpResult> {
  const clock = deps.clock ?? new SystemClock()
  const auth = await requireSignature(deps.sendSmsSecret, rawBody, headers, clock)
  if (auth) return auth

  if (!deps.residentSignInEnabled) return killSwitchOff()

  let payload: { user?: { phone?: string }; sms?: { otp?: string } }
  try {
    payload = JSON.parse(rawBody) as typeof payload
  } catch {
    return hookError(400, 'Invalid JSON payload')
  }

  const rawPhone = payload.user?.phone ?? ''
  const otp = payload.sms?.otp ?? ''
  if (!otp || otp.length < 4) {
    return hookError(400, 'OTP is required')
  }

  const phone = tryNormalizeKenyaPhone(rawPhone)
  if (!phone) {
    // Same copy as an unregistered number — do not reveal format vs registration.
    return hookError(400, 'Phone is not registered for this estate.')
  }

  const customer = await deps.customers.findActiveByPhone(phone)
  if (!customer) {
    return hookError(400, 'Phone is not registered for this estate.')
  }

  const ip = deps.clientIp ?? resolveClientIp(headers)
  const limited = await enforceOtpRateLimits({
    kv: deps.kv,
    phone,
    ip,
    clock,
  })
  if (!limited.allowed) {
    return envelope('RATE_LIMITED', 'Too many sign-in codes. Try again later.', {
      'Retry-After': String(limited.retryAfterSeconds),
    })
  }

  try {
    await deps.sms.sendOtp({ phone, otp })
  } catch (error) {
    const retryAfter =
      error instanceof SmsSendError ? error.retryAfterSeconds : 30
    return envelope(
      'SERVICE_UNAVAILABLE',
      error instanceof Error ? error.message : "Africa's Talking failed",
      { 'Retry-After': String(retryAfter) },
    )
  }

  return { status: 200, body: {} }
}

/**
 * POST /hooks/before-user-created — reject phones not on an active Customer.
 */
export async function handleBeforeUserCreatedHook(
  rawBody: string,
  headers: Headers,
  deps: HookDeps,
): Promise<HookHttpResult> {
  const clock = deps.clock ?? new SystemClock()
  const auth = await requireSignature(deps.beforeUserCreatedSecret, rawBody, headers, clock)
  if (auth) return auth

  if (!deps.residentSignInEnabled) return killSwitchOff()

  let payload: { user?: { phone?: string } }
  try {
    payload = JSON.parse(rawBody) as typeof payload
  } catch {
    return hookError(400, 'Invalid JSON payload')
  }

  const phone = tryNormalizeKenyaPhone(payload.user?.phone ?? '')
  if (!phone) {
    return hookError(400, 'Phone is not registered for this estate.')
  }

  const customer = await deps.customers.findActiveByPhone(phone)
  if (!customer) {
    return hookError(400, 'Phone is not registered for this estate.')
  }

  return { status: 200, body: {} }
}

export type CustomAccessTokenClaims = {
  aud: string
  exp: number
  iat: number
  sub: string
  email?: string
  phone?: string
  app_metadata?: Record<string, unknown>
  user_metadata?: Record<string, unknown>
  role: string
  aal?: string
  amr?: unknown
  session_id?: string
  is_anonymous?: boolean
  [key: string]: unknown
}

/**
 * POST /hooks/custom-access-token — enrich claims with customer_id, account_ids,
 * and swums_role RESIDENT (D7: all of a customer's accounts). Supabase's
 * required `role` stays `authenticated`; SWUMS role lives in app_metadata so
 * the JWT still validates. Portal middleware still takes customer_id from
 * CustomerIdentity (INV-16 / INV-17), never trusting these claims alone.
 */
export async function handleCustomAccessTokenHook(
  rawBody: string,
  headers: Headers,
  deps: HookDeps,
): Promise<HookHttpResult> {
  const clock = deps.clock ?? new SystemClock()
  const auth = await requireSignature(deps.customAccessTokenSecret, rawBody, headers, clock)
  if (auth) return auth

  if (!deps.residentSignInEnabled) {
    return hookError(403, 'Resident sign-in is not available')
  }

  let payload: {
    user_id?: string
    claims?: CustomAccessTokenClaims
    authentication_method?: string
  }
  try {
    payload = JSON.parse(rawBody) as typeof payload
  } catch {
    return hookError(400, 'Invalid JSON payload')
  }

  const claims = payload.claims
  if (!claims || typeof claims !== 'object') {
    return hookError(400, 'claims are required')
  }

  // Never replace Supabase's required role claim.
  const role = typeof claims.role === 'string' ? claims.role : 'authenticated'
  const phoneRaw = typeof claims.phone === 'string' ? claims.phone : ''
  const phone = tryNormalizeKenyaPhone(phoneRaw)

  const appMetadata: Record<string, unknown> = {
    ...(claims.app_metadata && typeof claims.app_metadata === 'object'
      ? claims.app_metadata
      : {}),
    swums_role: 'RESIDENT',
  }

  if (phone) {
    const customer = await deps.customers.findActiveByPhone(phone)
    if (customer) {
      appMetadata.customer_id = customer.customerId
      appMetadata.account_ids = customer.accountIds
    }
  }

  const nextClaims: CustomAccessTokenClaims = {
    ...claims,
    role,
    app_metadata: appMetadata,
  }

  return { status: 200, body: { claims: nextClaims } }
}

export function isResidentSignInEnabledFromEnv(env: {
  RESIDENT_SIGNIN_ENABLED?: string
}): boolean {
  return isResidentSignInEnabled(env.RESIDENT_SIGNIN_ENABLED)
}
