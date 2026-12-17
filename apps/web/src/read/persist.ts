/**
 * Ask the browser to keep the reader outbox. `persist()` may return false
 * without throwing; that is the hard warning on the route (spec §8.1).
 */
export async function requestPersistentStorage(
  storage: StorageManager | null = typeof navigator === 'undefined' ? null : navigator.storage,
): Promise<boolean> {
  if (!storage?.persist) return false
  try {
    if (typeof storage.persisted === 'function' && (await storage.persisted())) return true
    return await storage.persist()
  } catch {
    return false
  }
}

export function indexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null
}
