import { adminRoutes } from './admin'
import { callbacksRoutes } from './callbacks'
import { healthRoutes } from './health'
import { hooksRoutes } from './hooks'
import { portalRoutes } from './portal'
import { readerRoutes } from './reader'
import { signedLinkRoutes } from './signed-link'

/** Routes the web app may call. /hooks/* and /cb/* are deliberately absent. */
export const frontendRoutes = [
  ...healthRoutes,
  ...readerRoutes,
  ...portalRoutes,
  ...adminRoutes,
  ...signedLinkRoutes,
] as const

/** Server-to-server routes: Supabase Auth hooks, Daraja callbacks, delivery reports. */
export const serverOnlyRoutes = [...hooksRoutes, ...callbacksRoutes] as const

/** The whole contract, in the order openapi.json lists it. */
export const contractRoutes = [...frontendRoutes, ...serverOnlyRoutes] as const

export type FrontendRoutes = typeof frontendRoutes
export type ContractRoutes = typeof contractRoutes
export type ServerOnlyRoutes = typeof serverOnlyRoutes
