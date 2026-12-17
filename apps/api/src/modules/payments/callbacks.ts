/// <reference types="@cloudflare/workers-types" />

import {
  darajaC2bConfirmationRoute,
  darajaStkCallbackRoute,
  errorEnvelope,
  implement,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import type { Env } from '../../env'
import { persistRawCallbackThenEnqueue, type MpesaInboxKind } from './inbox'
import { timingSafeEqualString } from './timing-safe'

const DARAJA_OK = { ResultCode: 0, ResultDesc: 'Accepted' } as const

type CallbackBindings = Env

function envOf(c: Context): CallbackBindings {
  return c.env as CallbackBindings
}

function unauthorized() {
  return errorEnvelope('UNAUTHENTICATED', 'Callback path token is invalid')
}

function unavailable(message: string) {
  return errorEnvelope('SERVICE_UNAVAILABLE', message)
}

async function readRawBody(c: Context): Promise<string> {
  return c.req.text()
}

async function handleDarajaCallback(
  c: Context,
  options: {
    expectedToken: string | undefined
    providedToken: string
    kind: MpesaInboxKind
    correlationId: string
  },
) {
  const expected = options.expectedToken ?? ''
  if (!expected || !timingSafeEqualString(expected, options.providedToken)) {
    return c.json(unauthorized(), 401)
  }

  const env = envOf(c)
  // INV-02: never touch Postgres / Hyperdrive on this path.
  const rawBody = await readRawBody(c)

  try {
    await persistRawCallbackThenEnqueue({
      objects: env.OBJECTS,
      queue: env.MPESA_INBOX,
      kind: options.kind,
      correlationId: options.correlationId,
      rawBody,
    })
  } catch {
    return c.json(unavailable('Failed to persist callback to R2 or mpesa-inbox'), 503)
  }

  return c.json(DARAJA_OK, 200)
}

export const darajaC2bImplementation = implement(darajaC2bConfirmationRoute, async (c) => {
  const { token } = c.req.valid('param')
  const body = c.req.valid('json')
  return handleDarajaCallback(c, {
    expectedToken: envOf(c).DARAJA_C2B_CALLBACK_TOKEN,
    providedToken: token,
    kind: 'daraja_c2b',
    correlationId: body.TransID,
  })
})

export const darajaStkImplementation = implement(darajaStkCallbackRoute, async (c) => {
  const { token } = c.req.valid('param')
  const body = c.req.valid('json')
  return handleDarajaCallback(c, {
    expectedToken: envOf(c).DARAJA_STK_CALLBACK_TOKEN,
    providedToken: token,
    kind: 'daraja_stk',
    correlationId: body.Body.stkCallback.CheckoutRequestID,
  })
})

/** B1.12 Daraja callback implementations. DLR is registered from notifications (B2.03). */
export const callbackImplementations: readonly RouteImplementation[] = [
  darajaC2bImplementation,
  darajaStkImplementation,
]
