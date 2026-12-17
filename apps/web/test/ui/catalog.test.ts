import { describe, expect, it } from 'vitest'
import { LOCALES } from '../../src/i18n'
import { UI_MESSAGE_KEYS, uiMessages } from '../../src/ui/messages'

describe('ui i18n catalogs', () => {
  it('covers every ui string in en-KE and sw-KE', () => {
    const english = Object.keys(uiMessages['en-KE']).sort()
    const swahili = Object.keys(uiMessages['sw-KE']).sort()
    expect(swahili).toEqual(english)
    expect(UI_MESSAGE_KEYS).toHaveLength(english.length)
    for (const key of UI_MESSAGE_KEYS) {
      for (const locale of LOCALES) {
        expect(uiMessages[locale][key].trim().length, `${locale} ${key}`).toBeGreaterThan(0)
      }
    }
  })

  it('keeps the reader outbox labels exact in English and translated in Swahili', () => {
    expect(uiMessages['en-KE']['ui.sync.queued']).toBe('Saved on phone')
    expect(uiMessages['en-KE']['ui.sync.syncing']).toBe('Sending')
    expect(uiMessages['en-KE']['ui.sync.synced']).toBe('Sent')
    expect(uiMessages['en-KE']['ui.sync.rejected']).toBe('Fix needed')
    expect(uiMessages['en-KE']['ui.sync.conflict']).toBe('Sent to office')
    expect(uiMessages['en-KE']['ui.sync.now']).toBe('Sync now')
    expect(uiMessages['sw-KE']['ui.sync.queued']).toBe('Imehifadhiwa kwenye simu')
    expect(uiMessages['sw-KE']['ui.sync.now']).toBe('Tuma sasa')
    expect(uiMessages['sw-KE']['ui.status.paid']).toBe('Imelipwa')
  })
})
