// @vitest-environment jsdom
import { createMockHandlers } from '@swums/api-contract/mocks'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router'
import '@testing-library/jest-dom/vitest'
import { apiBaseUrl } from '../src/api'
import { Providers } from '../src/providers'
import { adminRoutes } from '../src/admin/routes'
import { portalRoutes } from '../src/portal/routes'
import { readRoutes } from '../src/read/routes'

const server = setupServer(...createMockHandlers({ baseUrl: apiBaseUrl }))

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  cleanup()
  server.resetHandlers()
})
afterAll(() => server.close())

function renderEntry(routes: Parameters<typeof createMemoryRouter>[0], path: string, basename?: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path], basename })
  return render(
    <Providers>
      <RouterProvider router={router} />
    </Providers>,
  )
}

describe('route shells', () => {
  it('renders the portal, staff, and reader placeholders on their own routes', async () => {
    const { unmount } = renderEntry(portalRoutes, '/')
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.getByText('Pay your water bill')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Send code/ })).toBeInTheDocument()
    unmount()

    renderEntry(adminRoutes, '/admin', '/admin')
    expect(screen.getByRole('heading', { name: 'SWUMS staff' })).toBeInTheDocument()
    expect(screen.getByText(/Staff console/)).toBeInTheDocument()

    cleanup()
    renderEntry(readRoutes, '/read', '/read')
    expect(screen.getByRole('heading', { name: 'SWUMS reader' })).toBeInTheDocument()
    expect(screen.getByText(/service worker is registered only on this entry/)).toBeInTheDocument()
  })

  it('switches the portal shell between en-KE and sw-KE', async () => {
    renderEntry(portalRoutes, '/')
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    await waitFor(() => expect(document.documentElement.lang).toBe('en-KE'))
    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'sw-KE' } })
    expect(document.documentElement.lang).toBe('sw-KE')
    expect(screen.getByRole('heading', { name: 'Ingia' })).toBeInTheDocument()
    expect(screen.getByText('Lipa bili yako ya maji')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Lugha' })).toBeInTheDocument()
  })
})
