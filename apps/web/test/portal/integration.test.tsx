// @vitest-environment jsdom
/**
 * F3.4 — §11 test 14 and the portal decisions the resident UI has to show.
 * INV-16 link order, INV-17 kill switch, D7 multi-account, D6 STK Push.
 */
import { accountExample, customerExample, ids, paymentIntentExample, type PaymentIntent } from '@swums/api-contract'
import { focusManager } from '@tanstack/react-query'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { apiBaseUrl } from '../../src/api'
import { createFakeCustomerAuth } from '../../src/portal/auth'
import { isLinkedTokenFresh } from '../../src/portal/link-account'
import { renderPortal, residentSession } from './render'

const server = setupServer()

beforeAll(() => {
  focusManager.setFocused(true)
    server.listen({ onUnhandledFrame: 'error' })
})
afterEach(() => {
  cleanup()
  server.resetHandlers()
  document.documentElement.lang = 'en-KE'
})
afterAll(() => server.close())

const secondAccount = {
  ...accountExample,
  id: ids.account2,
  account_number: 'H14',
  property_address: 'House H14, Example Estate, Syokimau',
}

const linkedMe = {
  customer: customerExample,
  accounts: [accountExample, secondAccount],
}

function dashboard(accountId: string) {
  return {
    account_id: accountId,
    balance: accountId === ids.account2 ? '1200.00' : '3370.00',
    last_payment: null,
    usage: [],
  }
}

function bearer(request: Request): string | null {
  return request.headers.get('authorization')
}

describe('§11 test 14 resident portal integration (INV-16, INV-17)', () => {
  it('INV-16 retries sign-out, links with the current bearer, then refreshes before reading accounts', async () => {
    const calls: string[] = []
    let signOuts = 0
    const auth = createFakeCustomerAuth({
      signOut: async (options) => {
        calls.push(`signOut:${options.scope}`)
        signOuts += 1
        if (signOuts === 1) throw new Error('still signed in')
      },
      refreshSession: async (session) => {
        calls.push('refresh')
        const linkedAt = '2027-01-14T09:00:00.512+03:00'
        const issuedAt = Math.floor(Date.parse(linkedAt) / 1000)
        expect(isLinkedTokenFresh(issuedAt, linkedAt)).toBe(true)
        expect(isLinkedTokenFresh(session.issuedAt, linkedAt)).toBe(false)
        return { ...session, accessToken: 'refreshed-token', issuedAt }
      },
    })
    server.use(
      http.get(`${apiBaseUrl}/portal/me`, ({ request }) => {
        calls.push(`me:${bearer(request)}`)
        if (bearer(request) !== 'Bearer refreshed-token') {
          return HttpResponse.json({ error: { code: 'NOT_LINKED', message: 'Not linked' } }, { status: 403 })
        }
        return HttpResponse.json(linkedMe)
      }),
      http.get(`${apiBaseUrl}/portal/accounts`, ({ request }) => {
        calls.push(`accounts:${bearer(request)}`)
        if (bearer(request) !== 'Bearer refreshed-token') {
          return HttpResponse.json({ error: { code: 'NOT_LINKED', message: 'Not linked' } }, { status: 403 })
        }
        return HttpResponse.json([accountExample, secondAccount])
      }),
      http.get(`${apiBaseUrl}/portal/accounts/:accountId/dashboard`, ({ params, request }) => {
        expect(bearer(request)).toBe('Bearer refreshed-token')
        return HttpResponse.json(dashboard(String(params.accountId)))
      }),
      http.get(`${apiBaseUrl}/portal/accounts/:accountId/invoices`, () =>
        HttpResponse.json({ items: [], next_cursor: null }),
      ),
      http.post(`${apiBaseUrl}/portal/link`, async ({ request }) => {
        calls.push('link')
        expect(bearer(request)).toBe('Bearer mock-resident-test')
        const body = (await request.json()) as { account_number: string }
        expect(body.account_number).toBe('H12')
        return HttpResponse.json({ ...linkedMe, linked_at: '2027-01-14T09:00:00.512+03:00' })
      }),
    )

    renderPortal({ auth, initialSession: residentSession() })
    expect(await screen.findByRole('heading', { name: 'Link your account' })).toBeInTheDocument()
    const accountField = screen.getByRole('textbox', { name: 'Account number' })
    expect(accountField).toHaveAccessibleName('Account number')
    fireEvent.change(accountField, { target: { value: 'h12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Link account' }))

    expect(await screen.findByText('KSh 3,370')).toBeInTheDocument()
    expect(calls.filter((call) => call.startsWith('signOut') || call === 'link' || call === 'refresh')).toEqual([
      'signOut:others',
      'signOut:others',
      'link',
      'refresh',
    ])
    expect(calls.find((call) => call.startsWith('me:'))).toBe('me:Bearer mock-resident-test')
    const accountCalls = calls.filter((call) => call.startsWith('accounts:'))
    expect(accountCalls.length).toBeGreaterThan(0)
    expect(accountCalls.every((call) => call === 'accounts:Bearer refreshed-token')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /tap to switch/ }))
    const dialog = screen.getByRole('dialog', { name: 'Switch account' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByText(/All accounts linked to H12/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('radio', { name: /H14/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use this account' }))
    expect(await screen.findByText('KSh 1,200')).toBeInTheDocument()
    expect(screen.queryByText('KSh 3,370')).not.toBeInTheDocument()
  })

  it('INV-16 clears local state when unlink revokes the bearer, and a stale token returns to sign-in', async () => {
    let unlinked = false
    server.use(
      http.get(`${apiBaseUrl}/portal/me`, ({ request }) => {
        if (unlinked || bearer(request) === 'Bearer stale-token') {
          return HttpResponse.json(
            { error: { code: 'TOKEN_STALE', message: 'Access token was issued before the current link' } },
            { status: 401 },
          )
        }
        return HttpResponse.json({ customer: customerExample, accounts: [accountExample] })
      }),
      http.get(`${apiBaseUrl}/portal/accounts`, () => HttpResponse.json([accountExample])),
      http.post(`${apiBaseUrl}/portal/unlink`, ({ request }) => {
        expect(bearer(request)).toBe('Bearer mock-resident-test')
        unlinked = true
        return HttpResponse.json({ unlinked: true })
      }),
    )

    renderPortal({ initialSession: residentSession(), path: '/account' })
    expect(await screen.findByText('Test Resident A')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Unlink this sign-in' }))
    const dialog = screen.getByRole('dialog', { name: 'Unlink this sign-in?' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unlink this sign-in' }))

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.queryByText('Test Resident A')).not.toBeInTheDocument()
    expect(screen.queryByText(/KSh/)).not.toBeInTheDocument()

    cleanup()
    renderPortal({ initialSession: { ...residentSession(), accessToken: 'stale-token' }, path: '/' })
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(await screen.findByText(/Your session ended/)).toBeInTheDocument()
    expect(screen.queryByText('Test Resident A')).not.toBeInTheDocument()
  })

  it('INV-17 shows Sign-in not available for the flag and for a 503 from the API', async () => {
    renderPortal({ auth: createFakeCustomerAuth({ signInEnabled: false }) })
    expect(await screen.findByRole('heading', { name: 'Sign-in not available' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Phone number' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'sw-KE' } })
    expect(await screen.findByRole('heading', { name: 'Kuingia hakupatikani' })).toBeInTheDocument()
    await waitFor(() => expect(document.documentElement.lang).toBe('sw-KE'))
    cleanup()

    server.use(
      http.get(`${apiBaseUrl}/portal/me`, () =>
        HttpResponse.json(
          { error: { code: 'SIGNIN_DISABLED', message: 'Resident sign-in is not available' } },
          { status: 503 },
        ),
      ),
    )
    renderPortal({ initialSession: residentSession() })
    expect(await screen.findByRole('heading', { name: 'Sign-in not available' })).toBeInTheDocument()
    expect(screen.queryByText('Test Resident A')).not.toBeInTheDocument()
    expect(screen.queryByText(/KSh/)).not.toBeInTheDocument()
  })

  it('shows phone-mismatch and rate-limit copy, and hides another customer account', async () => {
    server.use(
      http.get(`${apiBaseUrl}/portal/me`, () =>
        HttpResponse.json({ error: { code: 'NOT_LINKED', message: 'Not linked' } }, { status: 403 }),
      ),
      http.post(`${apiBaseUrl}/portal/link`, () =>
        HttpResponse.json(
          { error: { code: 'PHONE_MISMATCH', message: 'Verified phone does not match the customer record' } },
          { status: 403 },
        ),
      ),
    )
    renderPortal({ initialSession: residentSession() })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Account number' }), { target: { value: 'H12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Link account' }))
    const mismatch = await screen.findByRole('alert')
    expect(mismatch).toHaveTextContent(/different phone number/)
    cleanup()

    server.use(
      http.get(`${apiBaseUrl}/portal/me`, () =>
        HttpResponse.json({ error: { code: 'NOT_LINKED', message: 'Not linked' } }, { status: 403 }),
      ),
      http.post(`${apiBaseUrl}/portal/link`, () =>
        HttpResponse.json({ error: { code: 'RATE_LIMITED', message: 'Too many link attempts' } }, { status: 429 }),
      ),
    )
    renderPortal({ initialSession: residentSession() })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Account number' }), { target: { value: 'H12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Link account' }))
    expect(await screen.findByText(/Account linking is paused/)).toBeInTheDocument()
    cleanup()

    server.use(
      http.get(`${apiBaseUrl}/portal/me`, () =>
        HttpResponse.json({ error: { code: 'NOT_LINKED', message: 'Not linked' } }, { status: 403 }),
      ),
      http.post(`${apiBaseUrl}/portal/link`, () =>
        HttpResponse.json(
          { error: { code: 'ALREADY_LINKED', message: 'This sign-in already has an active link' } },
          { status: 409 },
        ),
      ),
    )
    renderPortal({ initialSession: residentSession() })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Account number' }), { target: { value: 'H12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Link account' }))
    expect(await screen.findByText(/already linked/i)).toBeInTheDocument()
    cleanup()

    server.use(
      http.get(`${apiBaseUrl}/portal/me`, () =>
        HttpResponse.json({ customer: customerExample, accounts: [accountExample] }),
      ),
      http.get(`${apiBaseUrl}/portal/accounts`, () => HttpResponse.json([accountExample])),
      http.get(`${apiBaseUrl}/portal/accounts/:accountId/dashboard`, () =>
        HttpResponse.json({ error: { code: 'NOT_FOUND', message: 'Account not found' } }, { status: 404 }),
      ),
      http.get(`${apiBaseUrl}/portal/accounts/:accountId/invoices`, () =>
        HttpResponse.json({ items: [], next_cursor: null }),
      ),
    )
    renderPortal({ initialSession: residentSession() })
    expect(await screen.findByText(/isn't on your sign-in/)).toBeInTheDocument()
    expect(screen.queryByText(/KSh/)).not.toBeInTheDocument()
    cleanup()

    server.use(
      http.get(`${apiBaseUrl}/portal/me`, () =>
        HttpResponse.json({ customer: customerExample, accounts: [accountExample] }),
      ),
      http.get(`${apiBaseUrl}/portal/accounts`, () => HttpResponse.json([accountExample])),
      http.get(`${apiBaseUrl}/portal/accounts/:accountId/dashboard`, () =>
        HttpResponse.json({ error: { code: 'FORBIDDEN', message: 'Not your account' } }, { status: 403 }),
      ),
      http.get(`${apiBaseUrl}/portal/accounts/:accountId/invoices`, () =>
        HttpResponse.json({ items: [], next_cursor: null }),
      ),
    )
    renderPortal({ initialSession: residentSession() })
    expect(await screen.findByText(/isn't on your sign-in/)).toBeInTheDocument()
    expect(screen.queryByText('Test Resident A')).not.toBeInTheDocument()
  })

  it('D6 sends a partial whole-shilling prompt to another Kenyan phone and polls until confirmed', async () => {
    let body: unknown
    let polls = 0
    const pending: PaymentIntent = { ...paymentIntentExample, display: 'PENDING', status: 'PENDING', payment_id: null }
    const confirmed: PaymentIntent = {
      ...paymentIntentExample,
      display: 'CONFIRMED',
      status: 'SUCCESS',
      payment_id: ids.payment,
    }
    server.use(
      http.get(`${apiBaseUrl}/portal/me`, () =>
        HttpResponse.json({ customer: customerExample, accounts: [accountExample] }),
      ),
      http.get(`${apiBaseUrl}/portal/accounts`, () => HttpResponse.json([accountExample])),
      http.get(`${apiBaseUrl}/portal/accounts/:accountId/dashboard`, () => HttpResponse.json(dashboard(ids.account))),
      http.get(`${apiBaseUrl}/portal/accounts/:accountId/invoices`, () =>
        HttpResponse.json({ items: [], next_cursor: null }),
      ),
      http.post(`${apiBaseUrl}/portal/accounts/:accountId/stk-push`, async ({ request }) => {
        expect(bearer(request)).toBe('Bearer mock-resident-test')
        body = await request.json()
        return HttpResponse.json(pending, { status: 202 })
      }),
      http.get(`${apiBaseUrl}/portal/payment-intents/:intentId`, () => {
        polls += 1
        return HttpResponse.json(polls === 1 ? pending : confirmed)
      }),
    )

    renderPortal({ initialSession: residentSession(), path: '/pay' })
    const amount = await screen.findByRole('textbox', { name: 'Amount (KSh)' })
    const phone = screen.getByRole('textbox', { name: 'M-Pesa phone' })
    await waitFor(() => expect(amount).toHaveValue('3370'))
    await waitFor(() => expect(phone).toHaveValue('0712 345 678'))
    fireEvent.change(amount, { target: { value: '1500' } })
    fireEvent.change(phone, { target: { value: '0112 345 678' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send M-Pesa prompt' }))
    expect(await screen.findByRole('heading', { name: 'Check your phone' })).toBeInTheDocument()
    expect(body).toEqual({ amount_kes: '1500', phone: '+254112345678' })
    expect(await screen.findByRole('heading', { name: 'Payment received' }, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByText(ids.payment)).toBeInTheDocument()
    expect(polls).toBeGreaterThan(1)
  })

  it('accepts a pasted one-time code into autocomplete fields', async () => {
    renderPortal()
    fireEvent.change(await screen.findByRole('textbox', { name: 'Phone number' }), { target: { value: '0712345678' } })
    fireEvent.click(screen.getByRole('button', { name: /Send code/ }))
    const first = await screen.findByRole('textbox', { name: 'Digit 1' })
    expect(first).toHaveAttribute('autocomplete', 'one-time-code')
    expect(first).toHaveAttribute('inputmode', 'numeric')
    fireEvent.paste(first, { clipboardData: { getData: () => '123456' } })
    expect(screen.getByRole('textbox', { name: 'Digit 6' })).toHaveValue('6')
    expect(screen.getByRole('button', { name: 'Verify' })).toBeEnabled()
  })
})
