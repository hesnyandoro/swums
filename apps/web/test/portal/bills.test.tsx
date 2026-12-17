// @vitest-environment jsdom
import { ids } from '@swums/api-contract'
import { cleanup, fireEvent, screen } from '@testing-library/react'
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

describe('invoices and receipts', () => {
  it('opens a bill with water and rounding lines and a PDF link', async () => {
    renderPortal({ initialSession: residentSession(), path: '/bills' })
    fireEvent.click(await screen.findByRole('link', { name: /2026-12/ }))
    expect(await screen.findByText(/Water/)).toBeInTheDocument()
    expect(screen.getByText(/Rounding/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Download PDF' })).toHaveAttribute(
      'href',
      expect.stringContaining(`/invoices/${ids.invoice}/pdf`),
    )
  })

  it('lists payment receipts', async () => {
    renderPortal({ initialSession: residentSession(), path: '/payments' })
    expect(await screen.findByText('TESTTX0001')).toBeInTheDocument()
    expect(screen.getByText('KSh 3,370')).toBeInTheDocument()
  })
})