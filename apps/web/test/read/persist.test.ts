import { describe, expect, it } from 'vitest'
import { requestPersistentStorage } from '../../src/read/persist'

function storage(persisted: boolean | null, persist: boolean | 'throw'): StorageManager {
  return {
    persisted: async () => {
      if (persisted === null) throw new Error('persisted failed')
      return persisted
    },
    persist: async () => {
      if (persist === 'throw') throw new Error('persist failed')
      return persist
    },
  } as StorageManager
}

describe('persistent storage', () => {
  it('warns when persist() is denied or missing', async () => {
    expect(await requestPersistentStorage(null)).toBe(false)
    expect(await requestPersistentStorage({} as StorageManager)).toBe(false)
    expect(await requestPersistentStorage(storage(false, false))).toBe(false)
    expect(await requestPersistentStorage(storage(false, 'throw'))).toBe(false)
    expect(await requestPersistentStorage(storage(null, true))).toBe(false)
  })

  it('accepts storage that is already persisted or that persist() grants', async () => {
    expect(await requestPersistentStorage(storage(true, false))).toBe(true)
    expect(await requestPersistentStorage(storage(false, true))).toBe(true)
  })
})
