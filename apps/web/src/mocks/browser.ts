import { createMockHandlers } from '@swums/api-contract/mocks'
import { setupWorker } from 'msw/browser'
import { reportMockHandlers } from './report-handlers'

/**
 * Dev-only API mock worker. This is not the reader service worker.
 * It is started only when `vite` is in dev and `VITE_API_MOCKS=true`.
 * The reader worker is `/sw.js` with scope `/read/` and is registered
 * from the /read entry in production builds.
 */
export async function startMockWorker(): Promise<void> {
  const worker = setupWorker(...reportMockHandlers(), ...createMockHandlers())
  await worker.start({
    onUnhandledFrame: 'bypass',
    quiet: true,
    serviceWorker: {
      url: '/mockServiceWorker.js',
      options: { scope: '/' },
    },
  })
}
