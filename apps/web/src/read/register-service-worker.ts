/**
 * Offline capture is only for the reader (spec §8.1). The portal stays
 * online-only, so this module is imported from the /read entry and nowhere else.
 * Scope /read/ keeps the worker from controlling / or /admin.
 */
export const READER_SERVICE_WORKER_URL = '/sw.js'
export const READER_SERVICE_WORKER_SCOPE = '/read/'

export function registerReaderServiceWorker(): void {
  if (!import.meta.env.PROD) return
  if (!('serviceWorker' in navigator)) return
  void navigator.serviceWorker
    .register(READER_SERVICE_WORKER_URL, { scope: READER_SERVICE_WORKER_SCOPE })
    .catch(() => {
      // The page must itself be under /read/ for the browser to accept this scope.
    })
}
