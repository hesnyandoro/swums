import type { PortalSession } from './auth'

const KEY = 'swums.portal.session'

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function isSession(value: unknown): value is PortalSession {
  if (!value || typeof value !== 'object') return false
  const session = value as Partial<PortalSession>
  return (
    typeof session.accessToken === 'string' &&
    session.accessToken.length > 0 &&
    typeof session.phoneE164 === 'string' &&
    typeof session.issuedAt === 'number' &&
    (session.refreshToken === undefined || typeof session.refreshToken === 'string')
  )
}

export function readPortalSession(storage: Store = globalThis.sessionStorage): PortalSession | null {
  try {
    const raw = storage.getItem(KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    return isSession(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function writePortalSession(session: PortalSession | null, storage: Store = globalThis.sessionStorage): void {
  try {
    if (!session) {
      storage.removeItem(KEY)
      return
    }
    storage.setItem(KEY, JSON.stringify(session))
  } catch {
    // Private mode can reject storage. The in-memory session still works.
  }
}
