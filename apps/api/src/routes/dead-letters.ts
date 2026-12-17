import {
  dismissDeadLetterRoute,
  errorEnvelope,
  implement,
  listDeadLettersRoute,
  replayDeadLetterRoute,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, type AuthVariables } from '../auth'
import type { Env } from '../env'
import {
  DeadLetterNotFoundError,
  dismissDeadLetter,
  listDeadLettersFromR2,
  replayDeadLetter,
} from '../modules/payments/dead-letters'

type DeadLetterContext = Context<{ Bindings: Env; Variables: AuthVariables }>

function staffOf(c: unknown) {
  return getStaffPrincipal((c as DeadLetterContext).get('principal'))
}

function envOf(c: unknown): Env {
  return (c as DeadLetterContext).env
}

/**
 * B1.14 admin dead-letter endpoints.
 * All three read/write R2 only on the happy path so listing works with Postgres down (INV-04).
 */
export const deadLetterImplementations: RouteImplementation[] = [
  implement(listDeadLettersRoute, async (c) => {
    const query = c.req.valid('query')
    // INV-04: never touch Hyperdrive / Postgres on this path.
    const page = await listDeadLettersFromR2({
      objects: envOf(c).OBJECTS,
      limit: query.limit,
      cursor: query.cursor,
      queue: query.queue,
      openOnly: query.open_only,
    })
    return c.json(page, 200)
  }),

  implement(replayDeadLetterRoute, async (c) => {
    const body = c.req.valid('json')
    const principal = staffOf(c)
    const env = envOf(c)
    try {
      const result = await replayDeadLetter({
        objects: env.OBJECTS,
        queue: env.MPESA_INBOX,
        key: body.key,
        by: principal.email,
      })
      return c.json(result, 200)
    } catch (error) {
      if (error instanceof DeadLetterNotFoundError) {
        return c.json(errorEnvelope('NOT_FOUND', 'Dead letter not found'), 404)
      }
      return c.json(errorEnvelope('SERVICE_UNAVAILABLE', 'Failed to replay dead letter'), 503)
    }
  }),

  implement(dismissDeadLetterRoute, async (c) => {
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      // R2 marker is the audit of record (who/when/reason); works with DB down (Gap 9 / INV-04).
      const result = await dismissDeadLetter({
        objects: envOf(c).OBJECTS,
        key: body.key,
        by: principal.email,
        reason: body.reason,
      })
      return c.json(result, 200)
    } catch (error) {
      if (error instanceof DeadLetterNotFoundError) {
        return c.json(errorEnvelope('NOT_FOUND', 'Dead letter not found'), 404)
      }
      return c.json(errorEnvelope('SERVICE_UNAVAILABLE', 'Failed to dismiss dead letter'), 503)
    }
  }),
]
