import { render } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { Providers } from '../../src/providers'
import { createMockCustomerAuth, type CustomerAuthClient, type PortalSession } from '../../src/portal/auth'
import { portalRouteObjects } from '../../src/portal/routes'

export function residentSession(phoneE164 = '+254712345678'): PortalSession {
  return { accessToken: 'mock-resident-test', phoneE164, issuedAt: 1_700_000_000 }
}

export function renderPortal(options?: {
  auth?: CustomerAuthClient
  initialSession?: PortalSession | null
  path?: string
}) {
  const router = createMemoryRouter(
    portalRouteObjects({
      auth: options?.auth ?? createMockCustomerAuth(),
      initialSession: options?.initialSession ?? null,
    }),
    { initialEntries: [options?.path ?? '/'] },
  )
  return render(
    <Providers>
      <RouterProvider router={router} />
    </Providers>,
  )
}
