import { useQuery } from '@tanstack/react-query'
import { getHealth } from './api'
import { LOCALES, LOCALE_LABELS, SAMPLE_INSTANT, isLocale, useI18n } from './i18n'

export type Surface = 'portal' | 'admin' | 'read'

export function Shell({ surface }: { surface: Surface }) {
  const { t, formatKes, formatNairobi, locale, setLocale } = useI18n()
  const health = useQuery({
    queryKey: ['health'],
    queryFn: getHealth,
  })

  const apiStatus =
    health.isSuccess ? t('shell.apiOk')
    : health.isError || health.fetchStatus === 'paused' ? t('shell.apiOffline')
    : t('shell.apiWaking')

  return (
    <main className="bg-surface text-text min-h-screen p-4 font-sans" data-surface={surface}>
      <h1 className="text-primary text-title">{t(`${surface}.title`)}</h1>
      <p className="text-muted mt-2 max-w-prose">{t(`${surface}.lede`)}</p>
      <p className="mt-4">
        <span className="text-muted">{t('shell.sampleAmount')}: </span>
        <span data-testid="sample-amount">{formatKes(3370)}</span>
      </p>
      <p className="mt-2">
        <span className="text-muted">{t('shell.sampleTime')}: </span>
        <time dateTime={SAMPLE_INSTANT.toISOString()}>{formatNairobi(SAMPLE_INSTANT)}</time>
      </p>
      <p className="mt-4" role="status">
        {apiStatus}
      </p>
      <div className="mt-4">
        <label className="block" htmlFor="shell-locale">
          {t('shell.locale')}
        </label>
        <select
          id="shell-locale"
          className="border-border bg-surface mt-1 block min-h-tap w-full max-w-xs rounded-md border px-3"
          value={locale}
          onChange={(event) => {
            if (isLocale(event.target.value)) setLocale(event.target.value)
          }}
        >
          {LOCALES.map((code) => (
            <option key={code} value={code}>
              {LOCALE_LABELS[code]}
            </option>
          ))}
        </select>
      </div>
    </main>
  )
}
