import { describe, expect, it } from 'vitest'
import { OUTBOX_LABEL_KEY } from '../../src/ui/sync-bar'
import { uiMessages } from '../../src/ui/messages'
import { readerCopy, type ReaderKey } from '../../src/read/copy'

const SYNC_LABELS = {
  'en-KE': {
    QUEUED: 'Saved on phone',
    SYNCING: 'Sending',
    SYNCED: 'Sent',
    REJECTED: 'Fix needed',
    CONFLICT: 'Sent to office',
  },
  'sw-KE': {
    QUEUED: 'Imehifadhiwa kwenye simu',
    SYNCING: 'Inatuma',
    SYNCED: 'Imetumwa',
    REJECTED: 'Inahitaji kurekebishwa',
    CONFLICT: 'Imetumwa ofisini',
  },
} as const

describe('reader copy', () => {
  it('covers every reader string in en-KE and sw-KE', () => {
    const english = Object.keys(readerCopy['en-KE']) as ReaderKey[]
    const swahili = Object.keys(readerCopy['sw-KE']) as ReaderKey[]
    expect(swahili).toEqual(english)
    for (const key of english) {
      expect(readerCopy['en-KE'][key].trim().length).toBeGreaterThan(0)
      expect(readerCopy['sw-KE'][key].trim().length).toBeGreaterThan(0)
    }
    expect(readerCopy['en-KE'].readingHelp).toContain('3 decimal')
    expect(readerCopy['en-KE'].persistWarning).toContain('not made storage persistent')
    expect(readerCopy['sw-KE'].persistWarning).toContain('si ya kudumu')
    expect(readerCopy['en-KE'].signInBanner).toContain('Sign in to sync')
  })

  it('uses the signed-off outbox labels in both locales', () => {
    for (const state of Object.keys(OUTBOX_LABEL_KEY) as (keyof typeof OUTBOX_LABEL_KEY)[]) {
      const key = OUTBOX_LABEL_KEY[state]
      expect(uiMessages['en-KE'][key]).toBe(SYNC_LABELS['en-KE'][state])
      expect(uiMessages['sw-KE'][key]).toBe(SYNC_LABELS['sw-KE'][state])
    }
  })
})
