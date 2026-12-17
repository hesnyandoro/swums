/**
 * Offline capture is only for the reader (§8.1). The portal stays online-only,
 * so this module is imported from the /read entry and nowhere else.
 * Scope /read/ keeps the worker from controlling / or /admin.
 */
export function registerReaderServiceWorker(): void {
  if (!import.meta.env.PROD) return
  if (!('serviceWorker' in navigator)) return
  void navigator.serviceWorker.register('/sw.js', { scope: '/read/' })
}
