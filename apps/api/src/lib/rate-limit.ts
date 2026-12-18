/**
 * KV-backed rate limiter (B2.05 / spec §9.1).
 *
 * Counters live in Workers KV (production) or {@link MemoryKv} (tests).
 * Time windows use an injectable {@link Clock} so `AsOfClock` keeps
 * `pnpm check:clock` honest and tests deterministic.
 */

import type { Clock } from '../clock'
import { SystemClock } from '../clock'

/** Minimal KV surface used by the limiter (Cloudflare KVNamespace-compatible). */
export interface RateLimitKv {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
  delete?(key: string): Promise<void>
}

/** In-memory KV stub for unit/integration tests. */
export class MemoryKv implements RateLimitKv {
  private readonly store = new Map<string, { value: string; expiresAtMs: number | null }>()

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  async get(key: string): Promise<string | null> {
    const row = this.store.get(key)
    if (!row) return null
    if (row.expiresAtMs !== null && this.nowMs() >= row.expiresAtMs) {
      this.store.delete(key)
      return null
    }
    return row.value
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    const ttl = options?.expirationTtl
    const expiresAtMs =
      typeof ttl === 'number' && ttl > 0 ? this.nowMs() + ttl * 1000 : null
    this.store.set(key, { value, expiresAtMs })
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key)
  }

  clear(): void {
    this.store.clear()
  }
}

export type RateLimitWindow = {
  /** Logical name (otp_phone_burst, stk_ip, …). */
  name: string
  /** Max hits allowed in the window (inclusive). */
  limit: number
  /** Window length in seconds. */
  windowSeconds: number
}

export type RateLimitDecision =
  | { allowed: true; remaining: number; limit: number; resetAt: Date }
  | {
      allowed: false
      remaining: 0
      limit: number
      resetAt: Date
      /** Seconds until the window resets (for Retry-After). */
      retryAfterSeconds: number
    }

export type RateLimitCheckInput = {
  kv: RateLimitKv
  /** Stable key fragment (hashed phone, IP, account id, token id). */
  subject: string
  window: RateLimitWindow
  clock?: Clock
  /** When true, do not increment — only read whether the next hit would pass. */
  peek?: boolean
}

/**
 * Spec §9.1 OTP examples: 3 codes / 10 minutes and 10 / day per phone.
 * Per-IP mirrors are slightly looser so one NAT does not starve a whole estate.
 */
export const OTP_RATE_LIMITS = {
  phoneBurst: { name: 'otp_phone_burst', limit: 3, windowSeconds: 10 * 60 },
  phoneDay: { name: 'otp_phone_day', limit: 10, windowSeconds: 24 * 60 * 60 },
  ipBurst: { name: 'otp_ip_burst', limit: 10, windowSeconds: 10 * 60 },
  ipDay: { name: 'otp_ip_day', limit: 30, windowSeconds: 24 * 60 * 60 },
} as const satisfies Record<string, RateLimitWindow>

/**
 * STK initiate KV ceilings (B2.05). Complements B1.16's open-prompt DB gate:
 * KV stops SMS-pump / account hammering across prompts; the DB gate stops a
 * second tap while one prompt is still open.
 */
export const STK_RATE_LIMITS = {
  account: { name: 'stk_account', limit: 5, windowSeconds: 10 * 60 },
  ip: { name: 'stk_ip', limit: 20, windowSeconds: 10 * 60 },
} as const satisfies Record<string, RateLimitWindow>

/** Signed-link view ceilings (B2.05 / §9.1 fallback page). */
export const SIGNED_LINK_RATE_LIMITS = {
  token: { name: 'signed_link_token', limit: 60, windowSeconds: 10 * 60 },
  ip: { name: 'signed_link_ip', limit: 120, windowSeconds: 10 * 60 },
} as const satisfies Record<string, RateLimitWindow>

/**
 * Portal account-link ceilings (B3.01 / §9.2): linking is rate-limited and
 * audit-logged. Per-subject (Supabase user id) and per-IP windows.
 */
export const LINK_RATE_LIMITS = {
  subject: { name: 'portal_link_subject', limit: 5, windowSeconds: 10 * 60 },
  ip: { name: 'portal_link_ip', limit: 20, windowSeconds: 10 * 60 },
} as const satisfies Record<string, RateLimitWindow>

function bucketStartSeconds(nowSeconds: number, windowSeconds: number): number {
  return Math.floor(nowSeconds / windowSeconds) * windowSeconds
}

function rateLimitKey(window: RateLimitWindow, subject: string, bucketStart: number): string {
  return `rl:${window.name}:${subject}:${bucketStart}`
}

/**
 * Fixed-window counter. Returns whether the subject may proceed and, when
 * denied, how many whole seconds remain until the window resets.
 */
export async function checkRateLimit(input: RateLimitCheckInput): Promise<RateLimitDecision> {
  const clock = input.clock ?? new SystemClock()
  const now = clock.now()
  const nowSeconds = Math.floor(now.getTime() / 1000)
  const bucketStart = bucketStartSeconds(nowSeconds, input.window.windowSeconds)
  const resetAt = new Date((bucketStart + input.window.windowSeconds) * 1000)
  const key = rateLimitKey(input.window, input.subject, bucketStart)
  const raw = await input.kv.get(key)
  const current = raw ? Number.parseInt(raw, 10) : 0
  const count = Number.isFinite(current) && current > 0 ? current : 0

  if (count >= input.window.limit) {
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000))
    return {
      allowed: false,
      remaining: 0,
      limit: input.window.limit,
      resetAt,
      retryAfterSeconds,
    }
  }

  if (!input.peek) {
    const next = count + 1
    // Keep the key a bit past the window so a late read still sees the counter.
    const expirationTtl = input.window.windowSeconds + 60
    await input.kv.put(key, String(next), { expirationTtl })
    return {
      allowed: true,
      remaining: Math.max(0, input.window.limit - next),
      limit: input.window.limit,
      resetAt,
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, input.window.limit - count - 1),
    limit: input.window.limit,
    resetAt,
  }
}

export type MultiWindowDecision =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number; window: RateLimitWindow }

/** First failing window wins; all windows are checked in order only while allowed. */
export async function checkRateLimits(
  kv: RateLimitKv,
  subject: string,
  windows: readonly RateLimitWindow[],
  clock?: Clock,
): Promise<MultiWindowDecision> {
  for (const window of windows) {
    const decision = await checkRateLimit({ kv, subject, window, clock })
    if (!decision.allowed) {
      return { allowed: false, retryAfterSeconds: decision.retryAfterSeconds, window }
    }
  }
  return { allowed: true }
}

export async function enforceOtpRateLimits(options: {
  kv: RateLimitKv
  phone: string
  ip: string
  clock?: Clock
}): Promise<MultiWindowDecision> {
  const phoneSubject = `phone:${options.phone}`
  const ipSubject = `ip:${options.ip || 'unknown'}`
  const phone = await checkRateLimits(
    options.kv,
    phoneSubject,
    [OTP_RATE_LIMITS.phoneBurst, OTP_RATE_LIMITS.phoneDay],
    options.clock,
  )
  if (!phone.allowed) return phone
  return checkRateLimits(
    options.kv,
    ipSubject,
    [OTP_RATE_LIMITS.ipBurst, OTP_RATE_LIMITS.ipDay],
    options.clock,
  )
}

export async function enforceStkInitiateRateLimits(options: {
  kv: RateLimitKv
  accountId: string
  ip: string
  clock?: Clock
}): Promise<MultiWindowDecision> {
  const account = await checkRateLimits(
    options.kv,
    `account:${options.accountId}`,
    [STK_RATE_LIMITS.account],
    options.clock,
  )
  if (!account.allowed) return account
  return checkRateLimits(
    options.kv,
    `ip:${options.ip || 'unknown'}`,
    [STK_RATE_LIMITS.ip],
    options.clock,
  )
}

export async function enforceSignedLinkViewRateLimits(options: {
  kv: RateLimitKv
  tokenId: string
  ip: string
  clock?: Clock
}): Promise<MultiWindowDecision> {
  const token = await checkRateLimits(
    options.kv,
    `token:${options.tokenId}`,
    [SIGNED_LINK_RATE_LIMITS.token],
    options.clock,
  )
  if (!token.allowed) return token
  return checkRateLimits(
    options.kv,
    `ip:${options.ip || 'unknown'}`,
    [SIGNED_LINK_RATE_LIMITS.ip],
    options.clock,
  )
}

export async function enforcePortalLinkRateLimits(options: {
  kv: RateLimitKv
  subject: string
  ip: string
  clock?: Clock
}): Promise<MultiWindowDecision> {
  const subject = await checkRateLimits(
    options.kv,
    `subject:${options.subject}`,
    [LINK_RATE_LIMITS.subject],
    options.clock,
  )
  if (!subject.allowed) return subject
  return checkRateLimits(
    options.kv,
    `ip:${options.ip || 'unknown'}`,
    [LINK_RATE_LIMITS.ip],
    options.clock,
  )
}
