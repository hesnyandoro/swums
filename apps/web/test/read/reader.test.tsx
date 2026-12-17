// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router'
import '@testing-library/jest-dom/vitest'
import { I18nProvider, SAMPLE_INSTANT } from '../../src/i18n'
import { createReadRoutes } from '../../src/read/routes'
import { memoryOutboxStore, newQueuedReading, type OutboxStore, type ReadingDraft, type StoredRoute } from '../../src/read/outbox'
import type { ReaderServices } from '../../src/read/reader-context'

const METER = '40000000-0000-4000-8000-000000000001'
const READING = '58000000-0000-4000-8000-000000000001'
const NOW = '2026-12-18T00:03:00+03:00'

const route: StoredRoute = {
  id: 'current',
  round_date: '2026-12-18',
  generated_at: SAMPLE_INSTANT.toISOString(),
  stops: [
    {
      meter_id: METER,
      serial_number: 'M-100',
      dial_digits: 5,
      account_number: 'H12',
      property_address: '12 Ridge Road',
      geo: null,
      previous_reading: { value: '1225.000', reading_date: '2026-11-25' },
      last_photo_ref: null,
    },
  ],
}

function servicesFor(store: OutboxStore, overrides: Partial<ReaderServices> = {}): ReaderServices {
  return {
    baseUrl: 'http://127.0.0.1:8787',
    openStore: async () => store,
    indexedDbAvailable: () => true,
    fetch: async () => {
      throw new Error('this test does not call the network')
    },
    persist: async () => false,
    now: () => SAMPLE_INSTANT,
    randomUUID: () => READING,
    geolocation: null,
    compress: async (file) => file,
    online: () => false,
    ...overrides,
  }
}

function renderReader(services: ReaderServices, path = '/') {
  const router = createMemoryRouter(createReadRoutes(services), { initialEntries: [path] })
  return render(
    <I18nProvider>
      <RouterProvider router={router} />
    </I18nProvider>,
  )
}

function exceptionDraft(): ReadingDraft {
  return {
    meterId: METER,
    accountNumber: 'H12',
    serialNumber: 'M-100',
    propertyAddress: '12 Ridge Road',
    dialDigits: 5,
    readingValue: null,
    exceptionCode: 'NO_ACCESS',
    readingDate: '2026-12-18',
    capturedAtDevice: NOW,
    gps: null,
    devicePreviousValue: '1225.000',
    photo: null,
  }
}

afterEach(() => cleanup())

describe('reader capture', () => {
  it('warns when storage is not persistent and saves 1234.567 while queued', async () => {
    const store = memoryOutboxStore({ route })
    renderReader(servicesFor(store))

    expect(await screen.findByText(/not made storage persistent/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeInTheDocument()
    expect(screen.getByText('0 unsent readings')).toBeInTheDocument()

    fireEvent.click(await screen.findByRole('link', { name: /H12/ }))
    expect(await screen.findByText(/Up to 3 decimal places/)).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Whole cubic metres' }), { target: { value: '1234' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Decimal dials' }), { target: { value: '5678' } })
    expect(screen.getByRole('textbox', { name: 'Decimal dials' })).toHaveValue('567')

    fireEvent.click(screen.getByRole('button', { name: 'Save on phone' }))
    await waitFor(async () => {
      const saved = await store.listReadings()
      expect(saved).toHaveLength(1)
      expect(saved[0]?.readingValue).toBe('1234.567')
    })
    const [saved] = await store.listReadings()
    expect(saved?.state).toBe('QUEUED')
    expect(saved?.clientReadingId).toBe(READING)
    expect(saved?.readingDate).toBe('2026-12-18')
    expect(saved?.capturedAtDevice).toBe(NOW)

    expect(await screen.findByText('1 unsent reading')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('link', { name: 'Outbox' }))
    expect(await screen.findByRole('heading', { name: 'Outbox' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: /H12/ }))
    expect(await screen.findByRole('link', { name: 'Edit' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()

    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'sw-KE' } })
    expect(await screen.findByText(/si ya kudumu/)).toBeInTheDocument()
  })

  it('saves an exception with no reading value', async () => {
    const store = memoryOutboxStore({ route })
    renderReader(servicesFor(store), `/stop/${METER}/exception`)
    fireEvent.click(await screen.findByRole('radio', { name: /Meter faulty/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save exception on phone' }))
    await waitFor(async () => {
      const saved = await store.listReadings()
      expect(saved[0]?.exceptionCode).toBe('METER_FAULTY')
      expect(saved[0]?.readingValue).toBeNull()
      expect(saved[0]?.state).toBe('QUEUED')
    })
  })

  it('leaves the outbox untouched and asks the reader to sign in when the API returns HTML', async () => {
    const reading = newQueuedReading(exceptionDraft(), READING, NOW)
    const store = memoryOutboxStore({ route, readings: [reading] })
    const before = await store.listReadings()
    renderReader(
      servicesFor(store, {
        online: () => true,
        fetch: async () =>
          new Response('<!doctype html><title>Sign in</title>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
      }),
    )

    expect(await screen.findByText(/Readings already saved on this phone stay here/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/read/')
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeDisabled()
    expect(await store.listReadings()).toEqual(before)
  })

  it('hides edit and delete after a reading has been sent to the office', async () => {
    const reading = { ...newQueuedReading(exceptionDraft(), READING, NOW), state: 'CONFLICT' as const, errorCode: 'DUPLICATE' }
    const store = memoryOutboxStore({ route, readings: [reading] })
    renderReader(servicesFor(store), `/reading/${READING}`)
    expect(await screen.findByText(/A new reading needs a new id/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })
})
