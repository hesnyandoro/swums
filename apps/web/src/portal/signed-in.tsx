import { Navigate, Outlet } from 'react-router'
import { ErrorState, LoadingState } from '../ui/states'
import { PortalApiError } from './api'
import { isRevokedSession, isSignInDisabled } from './access'
import { usePortalMe } from './data'
import { useOnline } from './online'
import { usePortal } from './session'

/** Signed-in routes. Offline still renders the child, which hides balances and Pay. */
export default function SignedInLayout() {
  const { session, signInEnabled } = usePortal()
  const online = useOnline()
  const me = usePortalMe()
  if (!signInEnabled || isSignInDisabled(me.error) || !session || isRevokedSession(me.error)) {
    return <Navigate to="/" replace />
  }
  if (!online) return <Outlet />
  if (me.isPending) return <LoadingState />
  if (me.error instanceof PortalApiError && me.error.code === 'NOT_LINKED') return <Navigate to="/" replace />
  if (me.error instanceof PortalApiError && me.error.code === 'PHONE_MISMATCH') return <Navigate to="/" replace />
  if (me.isError) return <ErrorState onRetry={() => void me.refetch()} />
  return <Outlet />
}
