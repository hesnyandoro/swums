import { lazy, Suspense, type ReactNode } from 'react'
import { createBrowserRouter, type RouteObject } from 'react-router'
import { AdminLayout } from './layout'
import { useAdminText } from './text'

const BillingRunPage = lazy(() => import('./screens/billing-run'))
const ReadingsPage = lazy(() => import('./screens/readings'))
const ReconciliationPage = lazy(() => import('./screens/reconciliation'))
const NotificationsPage = lazy(() => import('./screens/notifications'))

function ScreenFallback() {
  const t = useAdminText()
  return (
    <div aria-busy="true" className="flex flex-col gap-2 py-2">
      <p className="sr-only" role="status">
        {t('layout.loading')}
      </p>
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} aria-hidden="true" className="bg-surface-alt h-4 w-full rounded-sm" />
      ))}
    </div>
  )
}

function Screen({ children }: { children: ReactNode }) {
  return <Suspense fallback={<ScreenFallback />}>{children}</Suspense>
}

export const adminRoutes = [
  {
    path: '/',
    element: <AdminLayout />,
    children: [
      { index: true, element: <Screen><BillingRunPage /></Screen> },
      { path: 'readings', element: <Screen><ReadingsPage /></Screen> },
      { path: 'reconciliation', element: <Screen><ReconciliationPage /></Screen> },
      { path: 'notifications', element: <Screen><NotificationsPage /></Screen> },
    ],
  },
] satisfies RouteObject[]

export const adminRouter = createBrowserRouter(adminRoutes, { basename: '/admin' })
