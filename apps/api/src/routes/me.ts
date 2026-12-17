import {
  getAdminMeRoute,
  getReaderMeRoute,
  implement,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, type AuthVariables } from '../auth'

type MeContext = Context<{ Variables: AuthVariables }>

function staffMe(c: MeContext) {
  const principal = getStaffPrincipal(c.get('principal'))
  return c.json(principal, 200)
}

/** B1.10: /admin/me and /read/api/me return the Access principal. */
export const meImplementations: RouteImplementation[] = [
  implement(getAdminMeRoute, staffMe as never),
  implement(getReaderMeRoute, staffMe as never),
]
