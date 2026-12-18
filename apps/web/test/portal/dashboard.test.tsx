// @vitest-environment jsdom
import { accountExample, customerExample, ids } from '@swums/api-contract'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { createMockHandlers } from '@swums/api-contract/mocks'
import { apiBaseUrl } from '../../src/api'
import { renderPortal, residentSession } from './render'

const server = setupServer(...createMockHandlers({ baseUrl: apiBaseUrl }))

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  cleanup()
  server.resetHandlers()
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
})
afterAll(() => server.close())

const secondAccount = {
  ...accountExample,
  id: ids.account2,
  account_number: 'H14',
  property_address: 'House H14, Example Estate, Syokimau',
}

describe('resident dashboard', () => {
  it('switches between every account unlocked by the linked customer', async () => {
    server.use(
      http.get(`${apiBaseUrl}/portal/me`, () =>
        HttpResponse.json({ customer: customerExample, accounts: [accountExample, secondAccount] }),
      ),
      http.get(`${apiBaseUrl}/portal/accounts`, () => HttpResponse.json([accountExample, secondAccount])),
      http.get(`${apiBaseUrl}/portal/accounts/:accountId/dashboard`, ({ params }) =>
        HttpResponse.json({
          account_id: params.accountId,
          balance: params.accountId === ids.account2 ? '1200.00' : '3370.00',
          last_payment: null,
          usage: [],
        }),
      ),
    )
    renderPortal({ initialSession: residentSession() })
    expect(await screen.findByText('KSh 3,370')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /tap to switch/ }))
    expect(screen.getByText(/All accounts linked to H12 \(Test Resident A\)/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /H14/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Use this account' }))
    expect(await screen.findByText('KSh 1,200')).toBeInTheDocument()
    expect(screen.queryByText('KSh 3,370')).not.toBeInTheDocument()
  })

  it('hides the balance and Pay when the connection drops', async () => {
    renderPortal({ initialSession: residentSession() })
    expect(await screen.findAllByText('KSh 3,370')).not.toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Pay via M-Pesa' })).toBeInTheDocument()
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    fireEvent(window, new Event('offline'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Pay via M-Pesa' })).not.toBeInTheDocument())
    expect(screen.queryByText(/KSh/)).not.toBeInTheDocument()
    expect(screen.getByText("Can't connect")).toBeInTheDocument()
  })
})
