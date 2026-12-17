import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export const LOCALES = ['en-KE', 'sw-KE'] as const
export type Locale = (typeof LOCALES)[number]
export const NAIROBI_TIME_ZONE = 'Africa/Nairobi'
/** 17 Dec 2026 21:03 UTC is 18 Dec 2026 00:03 in Africa/Nairobi (no DST). */
export const SAMPLE_INSTANT = new Date('2026-12-17T21:03:00.000Z')

export const LOCALE_LABELS: Record<Locale, string> = {
  'en-KE': 'English',
  'sw-KE': 'Kiswahili',
}

const messages = {
  'en-KE': {
    'portal.title': 'SWUMS',
    'portal.lede': 'Resident portal. Online only. A saved balance is never shown here.',
    'admin.title': 'SWUMS staff',
    'admin.lede': 'Staff console. Screens land in later items.',
    'read.title': 'SWUMS reader',
    'read.lede':
      'Meter reader. Offline capture lands in a later item. The service worker is registered only on this entry.',
    'shell.apiOk': 'API ok',
    'shell.apiWaking': 'Waking up',
    'shell.apiOffline': "Can't connect",
    'shell.locale': 'Language',
    'shell.sampleAmount': 'Sample amount',
    'shell.sampleTime': 'Nairobi time',
  },
  'sw-KE': {
    'portal.title': 'SWUMS',
    'portal.lede': 'Tovuti ya wakaazi. Mtandaoni pekee. Salio lililohifadhiwa halionyeshwi hapa.',
    'admin.title': 'Wafanyakazi wa SWUMS',
    'admin.lede': 'Dashibodi ya wafanyakazi. Skrini zinakuja baadaye.',
    'read.title': 'Msomaji wa SWUMS',
    'read.lede':
      'Msomaji wa mita. Kurekodi nje ya mtandao kunakuja baadaye. Service worker inasajiliwa kwenye ukurasa huu pekee.',
    'shell.apiOk': 'API iko tayari',
    'shell.apiWaking': 'Inaamka',
    'shell.apiOffline': 'Haiwezi kuunganisha',
    'shell.locale': 'Lugha',
    'shell.sampleAmount': 'Kiasi cha mfano',
    'shell.sampleTime': 'Saa za Nairobi',
  },
} as const

export type MessageKey = keyof (typeof messages)['en-KE']

const plurals = {
  'en-KE': {
    'shell.unsent': { one: '{count} unsent reading', other: '{count} unsent readings' },
  },
  'sw-KE': {
    'shell.unsent': { one: 'usomaji {count} haujatumwa', other: 'usomaji {count} havijatumwa' },
  },
} as const

export type PluralKey = keyof (typeof plurals)['en-KE']

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value)
}

export function translate(locale: Locale, key: MessageKey): string {
  return messages[locale][key]
}

/** ICU-style one/other plural via Intl.PluralRules. `{count}` is the only placeholder. */
export function plural(locale: Locale, key: PluralKey, count: number): string {
  const rule = new Intl.PluralRules(locale).select(count)
  const forms = plurals[locale][key]
  const template = rule === 'one' ? forms.one : forms.other
  const formatted = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(count)
  return template.replaceAll('{count}', formatted)
}

/**
 * Whole shillings as "KSh 3,370", or ledger amounts with 2 decimals.
 * Intl's KES symbol is "Ksh" (and a no-break space); the design sample uses
 * the prefix "KSh" and a normal space. Grouping still comes from the locale.
 */
export function formatMoney(amount: number | string, locale: Locale, fractionDigits: 0 | 2 = 0): string {
  const value = typeof amount === 'string' ? Number(amount) : amount
  if (!Number.isFinite(value)) throw new Error('formatMoney expects a finite amount')
  if (fractionDigits === 0 && !Number.isInteger(value)) {
    throw new Error('formatKes expects whole shillings')
  }
  const grouped = new Intl.NumberFormat(locale, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
    useGrouping: true,
  }).format(value)
  return `KSh ${grouped}`
}

export function formatKes(amount: number | string, locale: Locale): string {
  return formatMoney(amount, locale, 0)
}

export function formatNairobi(date: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: NAIROBI_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}

interface I18nContextValue {
  locale: Locale
  setLocale: (locale: Locale) => void
  t: (key: MessageKey) => string
  formatKes: (amount: number | string) => string
  formatNairobi: (date: Date) => string
}

const I18nContext = createContext<I18nContextValue | null>(null)

export function I18nProvider({
  children,
  initialLocale = 'en-KE',
}: {
  children: ReactNode
  initialLocale?: Locale
}) {
  const [locale, setLocale] = useState<Locale>(initialLocale)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: (key) => translate(locale, key),
      formatKes: (amount) => formatKes(amount, locale),
      formatNairobi: (date) => formatNairobi(date, locale),
    }),
    [locale],
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  const value = useContext(I18nContext)
  if (!value) throw new Error('useI18n must be used within I18nProvider')
  return value
}
