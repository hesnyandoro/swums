import { useState, type ReactNode } from 'react'
import { NavLink } from 'react-router'
import { LOCALES, LOCALE_LABELS, isLocale } from '../i18n'
import { Button } from '../ui/button'
import { Banner } from '../ui/feedback'
import { Select } from '../ui/select'
import { Icon } from '../ui/icons'
import { usePortalCopy, type PortalMessageKey } from './copy'
import { PortalIcon } from './icons'
import { useOnline } from './online'

const NAV: { to: string; label: PortalMessageKey; end?: boolean }[] = [
  { to: '/', label: 'home', end: true },
  { to: '/bills', label: 'bills' },
  { to: '/payments', label: 'payments' },
  { to: '/account', label: 'account' },
]

export function PortalFrame({
  title,
  children,
  footer,
  showNav = false,
}: {
  title: string
  children: ReactNode
  footer?: ReactNode
  showNav?: boolean
}) {
  const { t, locale, setLocale, shell } = usePortalCopy()
  const online = useOnline()
  const [about, setAbout] = useState(false)

  return (
    <div className="bg-surface-alt text-text min-h-screen">
      <div className="mx-auto flex min-h-screen w-full max-w-[360px] flex-col">
        <header className="bg-primary text-surface flex h-16 items-center gap-3 pr-1 pl-4">
          <PortalIcon name="droplet" />
          <div className="min-w-0 flex-1">
            <p className="text-label truncate underline decoration-dotted">{t('estate')}</p>
            <h1 className="text-title truncate">{title}</h1>
          </div>
          <button
            type="button"
            className="text-surface inline-flex min-h-tap min-w-tap items-center justify-center rounded-md"
            aria-expanded={about}
            aria-label={t('about')}
            onClick={() => setAbout((open) => !open)}
          >
            <Icon name="info" size={24} />
          </button>
        </header>
        {about ? (
          <p className="bg-partial-bg text-partial-fg px-4 py-3 text-base">{t('aboutBody')}</p>
        ) : null}
        {online ? null : <Banner tone="offline">{shell('shell.apiOffline')}</Banner>}
        <div className="px-4 pt-4">
          <Select
            id="portal-locale"
            label={locale === 'en-KE' ? 'Language' : 'Lugha'}
            value={locale}
            onChange={(value) => {
              if (isLocale(value)) setLocale(value)
            }}
            options={LOCALES.map((code) => ({ value: code, label: LOCALE_LABELS[code] }))}
          />
        </div>
        <main className="flex flex-1 flex-col gap-4 p-4">{children}</main>
        {footer ? (
          <div className="border-divider bg-surface sticky bottom-0 border-t px-4 pt-3 pb-4">{footer}</div>
        ) : null}
        {showNav ? (
          <nav aria-label={t('home')} className="border-divider bg-surface sticky bottom-0 flex border-t">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `text-label flex min-h-tap flex-1 items-center justify-center px-1 text-center ${isActive ? 'text-primary font-medium' : 'text-muted'}`
                }
              >
                {t(item.label)}
              </NavLink>
            ))}
          </nav>
        ) : null}
      </div>
    </div>
  )
}

export function CantConnectPanel() {
  const { t } = usePortalCopy()
  return (
    <p className="text-muted max-w-prose" role="status">
      {t('cantConnectDetail')}
    </p>
  )
}

export function OfflineScreen({ title }: { title: string }) {
  return (
    <PortalFrame title={title}>
      <CantConnectPanel />
    </PortalFrame>
  )
}

export function WideButton({
  children,
  onClick,
  type = 'button',
  disabled = false,
  loading = false,
  variant = 'primary',
}: {
  children: ReactNode
  onClick?: () => void
  type?: 'button' | 'submit'
  disabled?: boolean
  loading?: boolean
  variant?: 'primary' | 'secondary'
}) {
  return (
    <Button type={type} variant={variant} className="w-full" disabled={disabled} loading={loading} onClick={onClick}>
      {children}
    </Button>
  )
}
