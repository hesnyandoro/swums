import { lazy, Suspense } from 'react'
import { ErrorState, LoadingState } from '../../ui/states'
import { PortalApiError } from '../api'
import { isRevokedSession, isSignInDisabled } from '../access'
import { usePortalCopy } from '../copy'
import { usePortalMe } from '../data'
import { PortalFrame } from '../frame'
import { useOnline } from '../online'
import { usePortal } from '../session'

const SignInScreen = lazy(() => import('./sign-in'))
const SignInUnavailable = lazy(() => import('./sign-in').then((mod) => ({ default: mod.SignInUnavailable })))
const LinkScreen = lazy(() => import('./link'))
const DashboardScreen = lazy(() => import('./dashboard'))

export default function HomeScreen() {
  const { session, signInEnabled } = usePortal()
  const online = useOnline()
  const me = usePortalMe()
  const { t } = usePortalCopy()

  if (!signInEnabled || isSignInDisabled(me.error)) {
    return (
      <Suspense fallback={<LoadingState />}>
        <SignInUnavailable />
      </Suspense>
    )
  }

  if (!session || isRevokedSession(me.error)) {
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
  if (me.error instanceof PortalApiError && me.error.code === 'PHONE_MISMATCH') {
    return (
      <PortalFrame title={t('linkTitle')}>
        <p role="alert">{t('linkPhoneMismatch')}</p>
      </PortalFrame>
    )
  }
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
