import { z } from '@hono/zod-openapi'
import { ErrorEnvelopeSchema } from './errors'

/** Security requirement names, registered as components in app.ts. */
export const security = {
  /** Cloudflare Access JWT (Cf-Access-Jwt-Assertion). Staff and reader routes (spec §9.1). */
  staff: [{ cfAccess: [] }],
  /** Supabase access token as a bearer token. /portal/* only (spec §9.1). */
  customer: [{ supabaseBearer: [] }],
  /** Standard Webhooks signature from Supabase Auth hooks (spec §9.1). */
  supabaseHook: [{ standardWebhooks: [] }],
  /** Unguessable path token, no header credential (Daraja, delivery reports, signed links). */
  none: [],
}

export function json<S extends z.ZodType>(schema: S, description: string, example: z.input<S>) {
  return {
    description,
    content: { 'application/json': { schema, example } },
  }
}

export function jsonBody<S extends z.ZodType>(schema: S, example: z.input<S>) {
  return {
    required: true,
    content: { 'application/json': { schema, example } },
  }
}

export function error(description: string) {
  return {
    description,
    content: { 'application/json': { schema: ErrorEnvelopeSchema } },
  }
}

const BinarySchema = z.string().openapi({ type: 'string', format: 'binary' })

export function pdf(description: string) {
  return { description, content: { 'application/pdf': { schema: BinarySchema } } }
}

export function csv(description: string, example: string) {
  return { description, content: { 'text/csv': { schema: z.string(), example } } }
}

export function html(description: string, example: string) {
  return { description, content: { 'text/html': { schema: z.string(), example } } }
}

type Merge<T extends readonly object[]> = T extends readonly [infer Head, ...infer Rest extends readonly object[]]
  ? Head & Merge<Rest>
  : unknown

/**
 * Combine response maps. Object spread would turn the numeric status keys into
 * strings, which zod-openapi then drops from the typed client; an intersection
 * keeps them numeric.
 */
export function responses<T extends readonly object[]>(...parts: T): Merge<T> {
  return Object.assign({}, ...parts) as Merge<T>
}

export const notImplemented = error('NOT_IMPLEMENTED: the contract route exists but its work item has not landed.')

/** Every route can answer 501 until implemented and 503 when Postgres or a dependency is down. */
export const baseErrors = {
  501: notImplemented,
  503: error('DATABASE_UNAVAILABLE or SERVICE_UNAVAILABLE.'),
}

export const staffErrors = responses(
  {
    400: error('VALIDATION_FAILED.'),
    401: error('UNAUTHENTICATED: missing or invalid Access token.'),
    403: error('FORBIDDEN: the staff role does not allow this action.'),
  },
  baseErrors,
)

export const customerErrors = responses(
  {
    400: error('VALIDATION_FAILED.'),
    401: error('UNAUTHENTICATED or TOKEN_STALE.'),
    403: error('NOT_LINKED or PHONE_MISMATCH.'),
  },
  baseErrors,
)

export const notFound = { 404: error('NOT_FOUND.') }

export function conflict(description: string) {
  return { 409: error(description) }
}
