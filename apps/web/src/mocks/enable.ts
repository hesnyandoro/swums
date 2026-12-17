/** Start contract MSW handlers in local dev. Production builds drop this branch. */
export async function enableMocks(): Promise<void> {
  if (import.meta.env.DEV && import.meta.env.VITE_API_MOCKS === 'true') {
    const { startMockWorker } = await import('./browser')
    await startMockWorker()
  }
}
