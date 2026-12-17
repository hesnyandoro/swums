import { lazy, Suspense } from 'react'
import { ErrorState, LoadingState } from '../../ui/states'
import { PortalApiError } from '../api'
import { usePortalCopy } from '../copy'
import { usePortalMe } from '../data'
import { PortalFrame } from '../frame'
import { useOnline } from '../online'
import { usePortal } from '../session'

const SignInScreen = lazy(() => import('./sign-in'))
const LinkScreen = lazy(() => import('./link'))
const DashboardScreen = lazy(() => import('./dashboard'))

export default function HomeScreen() {
  const { session } = usePortal()
  const online = useOnline()
  const me = usePortalMe()
  const { t } = usePortalCopy()

  if (!session) {
    return (
      <Suspense fallback={<LoadingState />}>
        <SignInScreen />
      </Suspense>
    )
  }

  if (!online) {
    return (
      <PortalFrame title={t('home')} showNav>
        <p className="text-muted" role="status">
          {t('cantConnectDetail')}
        </p>
      </PortalFrame>
    )
  }

  if (me.isPending) return <LoadingState />
  if (me.error instanceof PortalApiError && me.error.code === 'NOT_LINKED') {
    return (
      <Suspense fallback={<LoadingState />}>
        <LinkScreen />
      </Suspense>
    )
  }
  if (me.isError) return <ErrorState onRetry={() => void me.refetch()} />

  return (
    <Suspense fallback={<LoadingState />}>
      <DashboardScreen />
    </Suspense>
  )
}
