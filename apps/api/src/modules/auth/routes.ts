/**
 * Contract route implementations for Supabase Auth hooks (B2.05).
 */

import {
  beforeUserCreatedHookRoute,
  customAccessTokenHookRoute,
  implement,
  sendSmsHookRoute,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { createClock, type Clock } from '../../clock'
import type { Env } from '../../env'
import { MemoryKv, type RateLimitKv } from '../../lib/rate-limit'
import { asSqlClient, connectAppRw } from '../payments/db'
import {
  FakeCustomerPhoneLookup,
  PostgresCustomerPhoneLookup,
  type CustomerPhoneLookup,
} from './customers'
import {
  handleBeforeUserCreatedHook,
  handleCustomAccessTokenHook,
  handleSendSmsHook,
  isResidentSignInEnabledFromEnv,
  resolveClientIp,
  type HookDeps,
} from './hooks'
import { FakeSmsSender, resolveSmsSender, type SmsSender } from './sms'

export type AuthHookRouteDeps = {
  customers?: CustomerPhoneLookup
  sms?: SmsSender
  kv?: RateLimitKv
  /** Override secrets in tests without putting them on Env. */
  secrets?: {
    sendSms?: string
    beforeUserCreated?: string
    customAccessToken?: string
  }
  /** Test override for RESIDENT_SIGNIN_ENABLED (defaults to env). */
  residentSignInEnabled?: boolean
  /** Test clock (AsOfClock) so webhook timestamp windows stay deterministic. */
  clock?: Clock
}

function rateLimitKvFromEnv(env: Env): RateLimitKv {
  if (env.RATE_LIMIT_KV) return env.RATE_LIMIT_KV
  // Local/unit paths without a binding still need a store; MemoryKv never
  // persists across isolates — production must bind RATE_LIMIT_KV.
  return new MemoryKv()
}

async function buildDeps(c: Context, routeDeps: AuthHookRouteDeps): Promise<HookDeps> {
  // createContractApp smoke tests have no Worker Bindings; treat missing env as empty.
  const env = (c.env ?? {}) as Env
  let customers = routeDeps.customers
  if (!customers) {
    const connectionString = env.HYPERDRIVE?.connectionString
    if (connectionString) {
      const client = await connectAppRw(connectionString)
      // Per-request client: close after the handler finishes via waitUntil-free finally in caller.
      ;(c as Context & { __authHookPg?: { end: () => Promise<void> } }).__authHookPg = client
      customers = new PostgresCustomerPhoneLookup(asSqlClient(client))
    } else {
      customers = new FakeCustomerPhoneLookup()
    }
  }

  const sms = routeDeps.sms ?? resolveSmsSender(env)
  const kv = routeDeps.kv ?? rateLimitKvFromEnv(env)
  const clock =
    routeDeps.clock ??
    createClock({
      ENVIRONMENT: env.ENVIRONMENT,
      ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK,
      AS_OF: env.AS_OF,
    })

  return {
    sendSmsSecret: routeDeps.secrets?.sendSms ?? env.SEND_SMS_HOOK_SECRET,
    beforeUserCreatedSecret:
      routeDeps.secrets?.beforeUserCreated ?? env.BEFORE_USER_CREATED_HOOK_SECRET,
    customAccessTokenSecret:
      routeDeps.secrets?.customAccessToken ?? env.CUSTOM_ACCESS_TOKEN_HOOK_SECRET,
    residentSignInEnabled:
      routeDeps.residentSignInEnabled ?? isResidentSignInEnabledFromEnv(env),
    customers,
    sms,
    kv,
    clock,
    clientIp: resolveClientIp(c.req.raw.headers),
  }
}

async function closeHookPg(c: Context): Promise<void> {
  const client = (c as Context & { __authHookPg?: { end: () => Promise<void> } }).__authHookPg
  if (client) {
    await client.end().catch(() => undefined)
  }
}

function applyHookResult(c: Context, result: { status: number; body: unknown; headers?: Record<string, string> }) {
  if (result.headers) {
    for (const [key, value] of Object.entries(result.headers)) {
      c.header(key, value)
    }
  }
  return c.json(result.body as never, result.status as never)
}

export function createAuthHookImplementations(
  routeDeps: AuthHookRouteDeps = {},
): RouteImplementation[] {
  const sendSms = async (c: Context) => {
    try {
      const rawBody = await c.req.text()
      const deps = await buildDeps(c, routeDeps)
      const result = await handleSendSmsHook(rawBody, c.req.raw.headers, deps)
      return applyHookResult(c, result)
    } finally {
      await closeHookPg(c)
    }
  }

  const beforeUser = async (c: Context) => {
    try {
      const rawBody = await c.req.text()
      const deps = await buildDeps(c, routeDeps)
      const result = await handleBeforeUserCreatedHook(rawBody, c.req.raw.headers, deps)
      return applyHookResult(c, result)
    } finally {
      await closeHookPg(c)
    }
  }

  const customAccess = async (c: Context) => {
    try {
      const rawBody = await c.req.text()
      const deps = await buildDeps(c, routeDeps)
      const result = await handleCustomAccessTokenHook(rawBody, c.req.raw.headers, deps)
      return applyHookResult(c, result)
    } finally {
      await closeHookPg(c)
    }
  }

  return [
    implement(sendSmsHookRoute, sendSms as never),
    implement(beforeUserCreatedHookRoute, beforeUser as never),
    implement(customAccessTokenHookRoute, customAccess as never),
  ]
}

/** Default Worker registrations. Tests inject FakeSmsSender / MemoryKv via createAuthHookImplementations. */
export const authHookImplementations: RouteImplementation[] = createAuthHookImplementations()

/** Re-export fakes for tests. */
export { FakeSmsSender, FakeCustomerPhoneLookup }
