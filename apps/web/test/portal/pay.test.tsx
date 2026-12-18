// @vitest-environment jsdom
import { ids, paymentIntentExample, type PaymentIntent } from '@swums/api-contract'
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
})
afterAll(() => server.close())

function intent(overrides: Partial<PaymentIntent>): PaymentIntent {
  return { ...paymentIntentExample, ...overrides }
}

async function openPayForm() {
  renderPortal({ initialSession: residentSession(), path: '/pay' })
  await screen.findByRole('textbox', { name: 'Amount (KSh)' })
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Amount (KSh)' })).toHaveValue('3370'))
}

describe('STK push', () => {
  it('sends a partial whole-shilling amount from any Kenyan phone', async () => {
    let body: unknown
    server.use(
      http.post(`${apiBaseUrl}/portal/accounts/:accountId/stk-push`, async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(paymentIntentExample, { status: 202 })
      }),
    )
    await openPayForm()
    fireEvent.change(screen.getByRole('textbox', { name: 'Amount (KSh)' }), { target: { value: '1500' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'M-Pesa phone' }), { target: { value: '0112 345 678' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send M-Pesa prompt' }))
    expect(await screen.findByRole('heading', { name: 'Check your phone' })).toBeInTheDocument()
    expect(body).toEqual({ amount_kes: '1500', phone: '+254112345678' })
  })

  it('rejects an 08 number and an amount above the balance without posting', async () => {
    let posts = 0
    server.use(
      http.post(`${apiBaseUrl}/portal/accounts/:accountId/stk-push`, () => {
        posts += 1
        return HttpResponse.json(paymentIntentExample, { status: 202 })
      }),
    )
    await openPayForm()
    fireEvent.change(screen.getByRole('textbox', { name: 'M-Pesa phone' }), { target: { value: '0812345678' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send M-Pesa prompt' }))
    expect(await screen.findByText(/Enter a Kenyan phone number/)).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'M-Pesa phone' }), { target: { value: '+254712345678' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Amount (KSh)' }), { target: { value: '9999' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send M-Pesa prompt' }))
    expect(await screen.findByText(/up to the amount due/)).toBeInTheDocument()
    expect(posts).toBe(0)
  })

  it('ignores a second tap while the prompt is still being sent', async () => {
    let posts = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.post(`${apiBaseUrl}/portal/accounts/:accountId/stk-push`, async () => {
        posts += 1
        await gate
        return HttpResponse.json(paymentIntentExample, { status: 202 })
      }),
    )
    await openPayForm()
    const button = screen.getByRole('button', { name: 'Send M-Pesa prompt' })
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(posts).toBe(1))
    release()
    expect(await screen.findByRole('heading', { name: 'Check your phone' })).toBeInTheDocument()
    expect(posts).toBe(1)
  })

  it.each([
    ['PENDING', intent({ display: 'PENDING', status: 'PENDING', payment_id: null }), 'Check your phone', null],
    ['CONFIRMING', intent({ display: 'CONFIRMED', status: 'SUCCESS', payment_id: null }), 'Confirming your payment', null],
    ['CONFIRMED', intent({ display: 'CONFIRMED', status: 'SUCCESS', payment_id: ids.payment }), 'Payment received', ids.payment],
    ['CANCELLED', intent({ display: 'CANCELLED', status: 'CANCELLED', payment_id: null }), 'You cancelled the request', null],
    ['FAILED', intent({ display: 'FAILED', status: 'FAILED', payment_id: null }), "The payment didn't go through", null],
    ['EXPIRED', intent({ display: 'EXPIRED', status: 'EXPIRED', payment_id: null }), 'No answer from M-Pesa', 'processed safely'],
  ] as const)('shows the %s state', async (name, payload, heading, extra) => {
    server.use(
      http.get(`${apiBaseUrl}/portal/payment-intents/:intentId`, () => HttpResponse.json(payload)),
    )
    renderPortal({ initialSession: residentSession(), path: `/pay/${ids.intent}` })
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument()
    if (name === 'CONFIRMING') {
      expect(screen.queryByRole('heading', { name: 'Payment received' })).not.toBeInTheDocument()
    }
    if (name === 'CONFIRMED') {
      expect(screen.getByText(ids.payment)).toBeInTheDocument()
    }
    if (extra && name === 'EXPIRED') {
      expect(screen.getByText(/processed safely/)).toBeInTheDocument()
    }
  })
})
