// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { createMockCustomerAuth } from '../../src/portal/auth'
import { renderPortal } from './render'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function sendCode(phone: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Phone number' }), { target: { value: phone } })
  fireEvent.click(screen.getByRole('button', { name: /Send code/ }))
  expect(await screen.findByRole('heading', { name: 'Enter code' })).toBeInTheDocument()
}

describe('phone and OTP sign-in', () => {
  it('pastes a code into the one-time-code fields and keeps the unregistered-number copy neutral', async () => {
    renderPortal()
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    await sendCode('0712 345 678')
    expect(screen.getByText(/If this number can sign in, we sent a 6-digit code to 0712 345 678/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/not registered|unregistered/i)
    const first = screen.getByRole('textbox', { name: 'Digit 1' })
    expect(first).toHaveAttribute('autocomplete', 'one-time-code')
    fireEvent.paste(first, { clipboardData: { getData: () => '12 34-56' } })
    expect(screen.getByRole('textbox', { name: 'Digit 1' })).toHaveValue('1')
    expect(screen.getByRole('textbox', { name: 'Digit 6' })).toHaveValue('6')
    expect(screen.getByRole('button', { name: 'Verify' })).toBeEnabled()
  })

  it('holds resend for 60 seconds, then sends another code', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let requests = 0
    const auth = createMockCustomerAuth({
      requestCode: async () => {
        requests += 1
        return 'sent'
      },
    })
    renderPortal({ auth })
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    await sendCode('0712345678')
    expect(await screen.findByRole('button', { name: 'Resend code in 1:00' })).toBeDisabled()
    expect(requests).toBe(1)
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    const resend = screen.getByRole('button', { name: 'Resend code' })
    expect(resend).toBeEnabled()
    fireEvent.click(resend)
    await waitFor(() => expect(requests).toBe(2))
  })

  it('shows the office and signed-link guidance when sign-in is turned off', async () => {
    renderPortal({ auth: createMockCustomerAuth({ signInEnabled: false }) })
    expect(await screen.findByRole('heading', { name: 'Sign-in not available' })).toBeInTheDocument()
    expect(screen.getByText(/\[Office phone\]/)).toBeInTheDocument()
    expect(screen.getByText(/\[Office hours\]/)).toBeInTheDocument()
    expect(screen.getByText(/signed link/i)).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Phone number' })).not.toBeInTheDocument()
  })
})
