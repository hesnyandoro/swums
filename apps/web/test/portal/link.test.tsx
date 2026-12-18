// @vitest-environment jsdom
import { accountExample, customerExample } from '@swums/api-contract'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { apiBaseUrl } from '../../src/api'
import { createMockCustomerAuth } from '../../src/portal/auth'
import { renderPortal, residentSession } from './render'

const server = setupServer()

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  cleanup()
  server.resetHandlers()
})
afterAll(() => server.close())

const linkedMe = { customer: customerExample, accounts: [accountExample], linked_at: '2027-01-14T09:00:00.512+03:00' }

function installMe(calls: string[]) {
  let linked = false
  server.use(
    http.get(`${apiBaseUrl}/portal/me`, () => {
      if (!linked) {
        return HttpResponse.json({ error: { code: 'NOT_LINKED', message: 'Not linked' } }, { status: 403 })
      }
      return HttpResponse.json(linkedMe)
    }),
    http.get(`${apiBaseUrl}/portal/accounts/:accountId/dashboard`, () =>
      HttpResponse.json({
        account_id: accountExample.id,
        balance: '3370.00',
        last_payment: null,
        usage: [],
      }),
    ),
    http.get(`${apiBaseUrl}/portal/accounts/:accountId/invoices`, () =>
      HttpResponse.json({ items: [], next_cursor: null }),
    ),
    http.post(`${apiBaseUrl}/portal/link`, async ({ request }) => {
      calls.push('link')
      const body = (await request.json()) as { account_number: string }
      expect(body.account_number).toBe('H12')
      linked = true
      return HttpResponse.json(linkedMe)
    }),
  )
}

async function submitAccount() {
  expect(await screen.findByRole('heading', { name: 'Link your account' })).toBeInTheDocument()
  expect(screen.getByText(/unlink it first, then link again/i)).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: 'Account number' }), { target: { value: 'h12' } })
  fireEvent.click(screen.getByRole('button', { name: 'Link account' }))
}

const LINKED_AT = '2027-01-14T09:00:00.512+03:00'
const FRESH_IAT = Math.floor(Date.parse(LINKED_AT) / 1000)

describe('§11 test 14 account linking UI', () => {
  it('INV-16 signs out other sessions before the link call, then refreshes a fresh iat', async () => {
    const calls: string[] = []
    installMe(calls)
    const auth = createMockCustomerAuth({
      signOut: async (options) => {
        calls.push(`signOut:${options.scope}`)
      },
      refreshSession: async (session) => {
        calls.push('refresh')
        return { ...session, accessToken: `${session.accessToken}.r`, issuedAt: FRESH_IAT }
      },
    })
    renderPortal({ auth, initialSession: residentSession() })
    await submitAccount()
    await waitFor(() => expect(calls).toEqual(['signOut:others', 'link', 'refresh']))
  })

  it('INV-16 blocks linking when sign-out keeps failing', async () => {
    const calls: string[] = []
    installMe(calls)
    const auth = createMockCustomerAuth({
      signOut: async () => {
        calls.push('signOut:others')
        throw new Error('still signed in')
      },
    })
    renderPortal({ auth, initialSession: residentSession() })
    await submitAccount()
    await waitFor(() => expect(screen.getByText(/couldn't sign out your other sessions/i)).toBeInTheDocument())
    expect(calls).toEqual(['signOut:others', 'signOut:others', 'signOut:others'])
    expect(calls).not.toContain('link')
  })

  it('INV-16 drops a refreshed token whose iat is still below floor(linked_at) - 2', async () => {
    const calls: string[] = []
    let dashboards = 0
    installMe(calls)
    server.use(
      http.get(`${apiBaseUrl}/portal/accounts/:accountId/dashboard`, () => {
        dashboards += 1
        return HttpResponse.json({
          account_id: accountExample.id,
          balance: '3370.00',
          last_payment: null,
          usage: [],
        })
      }),
    )
    const auth = createMockCustomerAuth({
      signOut: async (options) => {
        calls.push(`signOut:${options.scope}`)
      },
      refreshSession: async (session) => {
        calls.push('refresh')
        return session
      },
    })
    renderPortal({ auth, initialSession: residentSession() })
    await submitAccount()
    await waitFor(() => expect(screen.getByText(/this session is out of date/i)).toBeInTheDocument())
    expect(calls).toEqual(['signOut:others', 'link', 'refresh', 'refresh', 'refresh'])
    expect(dashboards).toBe(0)
    expect(screen.queryByText('KSh 3,370')).not.toBeInTheDocument()
  })
})
