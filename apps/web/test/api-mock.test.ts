import { createMockHandlers } from '@swums/api-contract/mocks'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { apiBaseUrl, getHealth } from '../src/api'

const server = setupServer(...createMockHandlers({ baseUrl: apiBaseUrl }))

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

describe('typed client through MSW', () => {
  it('reads health from the contract mock handlers', async () => {
    await expect(getHealth()).resolves.toEqual({ status: 'ok' })
  })
})
