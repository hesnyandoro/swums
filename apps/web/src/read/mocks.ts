/**
 * The reader calls the live API unless local dev opts into contract mocks.
 * Production builds drop this branch, so the MSW worker stays out of /read.
 */
export async function enableReaderMocks(): Promise<void> {
  if (!import.meta.env.DEV || import.meta.env.VITE_USE_MOCKS !== 'true') return
  const { startMockWorker } = await import('../mocks/browser')
  await startMockWorker()
}
