import { lazy, Suspense } from 'react'
import { createBrowserRouter, Outlet, type RouteObject } from 'react-router'
import { LoadingState } from '../ui/states'
import { createMockCustomerAuth, type CustomerAuthClient, type PortalSession } from './auth'
import { PortalProvider } from './session'

const HomeScreen = lazy(() => import('./screens/home'))
const SignedInLayout = lazy(() => import('./signed-in'))
const BillsScreen = lazy(() => import('./screens/bills'))
const InvoiceScreen = lazy(() => import('./screens/bills').then((mod) => ({ default: mod.InvoiceScreen })))
const PaymentsScreen = lazy(() => import('./screens/payments'))
const PayScreen = lazy(() => import('./screens/pay'))
const AccountScreen = lazy(() => import('./screens/account'))

function PortalRoot({
  auth,
  initialSession,
}: {
  auth: CustomerAuthClient
  initialSession: PortalSession | null
}) {
  return (
    <PortalProvider auth={auth} initialSession={initialSession}>
      <Suspense fallback={<LoadingState />}>
        <Outlet />
      </Suspense>
    </PortalProvider>
  )
}

export function portalRouteObjects(options?: {
  auth?: CustomerAuthClient
  initialSession?: PortalSession | null
}): RouteObject[] {
  const auth = options?.auth ?? createMockCustomerAuth()
  const initialSession = options?.initialSession ?? null
  return [
    {
      path: '/',
      element: <PortalRoot auth={auth} initialSession={initialSession} />,
      children: [
        { index: true, element: <HomeScreen /> },
        {
          element: <SignedInLayout />,
          children: [
            { path: 'bills', element: <BillsScreen /> },
            { path: 'bills/:invoiceId', element: <InvoiceScreen /> },
            { path: 'payments', element: <PaymentsScreen /> },
            { path: 'pay', element: <PayScreen /> },
            { path: 'pay/:intentId', element: <PayScreen /> },
            { path: 'account', element: <AccountScreen /> },
          ],
        },
      ],
    },
  ]
}

const browserAuth = createMockCustomerAuth()

export const portalRoutes = portalRouteObjects({ auth: browserAuth })

export const portalRouter = createBrowserRouter(portalRoutes)
