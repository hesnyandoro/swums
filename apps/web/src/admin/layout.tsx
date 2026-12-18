import { useQuery } from '@tanstack/react-query'
import { NavLink, Outlet } from 'react-router'
import { LOCALES, LOCALE_LABELS, isLocale, useI18n } from '../i18n'
import { cx } from '../ui/cx'
import { getAdminMe } from './api'
import type { AdminKey } from './copy'
import { useAdminText } from './text'

const LINKS: readonly { to: string; label: AdminKey; end?: boolean }[] = [
  { to: '/dashboard', label: 'nav.dashboard' },
  { to: '/', label: 'nav.billing', end: true },
  { to: '/customers', label: 'nav.customers' },
  { to: '/meters', label: 'nav.meters' },
  { to: '/readings', label: 'nav.readings' },
  { to: '/tariffs', label: 'nav.tariffs' },
  { to: '/approvals', label: 'nav.approvals' },
  { to: '/corrections', label: 'nav.corrections' },
  { to: '/reconciliation', label: 'nav.reconciliation' },
  { to: '/notifications', label: 'nav.notifications' },
  { to: '/reports', label: 'nav.reports' },
  { to: '/dead-letters', label: 'nav.letters' },
  { to: '/import', label: 'nav.import' },
]

export function AdminLayout() {
  const t = useAdminText()
  const { t: shell, locale, setLocale } = useI18n()
  const me = useQuery({ queryKey: ['admin', 'me'], queryFn: getAdminMe })

  return (
    <div className="bg-surface text-text min-h-screen md:flex">
      <a href="#admin-main" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-surface focus:p-2">
        {t('layout.nav')}
      </a>
      <aside className="border-divider bg-surface-alt md:w-[248px] md:shrink-0 md:border-r">
        <div className="px-4 py-4">
          <h1 className="text-title text-primary">{t('layout.brand')}</h1>
          <p className="text-caption text-muted">{t('layout.access')}</p>
          {me.data ? <p className="text-caption mt-1 break-all">{me.data.email}</p> : null}
        </div>
        <nav aria-label={t('layout.nav')} className="flex gap-2 overflow-x-auto px-2 pb-3 md:flex-col md:px-3">
          {LINKS.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              className={({ isActive }) =>
                cx(
                  'inline-flex min-h-tap shrink-0 items-center rounded-md px-3 text-base font-medium',
                  isActive ? 'bg-partial-bg text-primary' : 'text-text hover:bg-surface',
                )
              }
            >
              {t(link.label)}
            </NavLink>
          ))}
        </nav>
        <div className="px-4 pb-4">
          <label className="text-label block" htmlFor="admin-locale">
            {shell('shell.locale')}
          </label>
          <select
            id="admin-locale"
            className="border-border bg-surface mt-1 block min-h-tap w-full rounded-md border px-3"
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
      </aside>
      <div id="admin-main" className="min-w-0 flex-1 p-4 md:p-8">
        <Outlet />
      </div>
    </div>
  )
}
