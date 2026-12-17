import { errorEnvelope } from '@swums/api-contract'
import type { MiddlewareHandler } from 'hono'

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * Rejects browser writes whose Origin is a different site than the request URL.
 * Missing Origin is allowed for now: non-browser callers and the callback
 * routes (B1.12) do not send one. Webhook paths get their own checks later.
 */
export const crossSiteWriteGuard: MiddlewareHandler = async (c, next) => {
  if (!MUTATING.has(c.req.method)) {
    await next()
    return
  }

  const origin = c.req.header('origin')
  if (!origin) {
    await next()
    return
  }

  let originUrl: URL
  try {
    originUrl = new URL(origin)
  } catch {
    return c.json(errorEnvelope('CROSS_SITE_REJECTED', 'Origin is not a valid URL'), 403)
  }

  const requestUrl = new URL(c.req.url)
  if (originUrl.origin !== requestUrl.origin) {
    return c.json(errorEnvelope('CROSS_SITE_REJECTED', 'Cross-site writes are rejected'), 403)
  }

  await next()
}
