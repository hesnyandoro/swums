import { useEffect, useState } from 'react'
import type { Account } from '@swums/api-contract'
import { Button } from '../ui/button'
import { usePortalCopy } from './copy'
import { PortalIcon } from './icons'

export function AccountSwitcher({
  accounts,
  selected,
  customerName,
  onSelect,
}: {
  accounts: readonly Account[]
  selected: Account | null
  customerName: string
  onSelect: (accountId: string) => void
}) {
  const { t } = usePortalCopy()
  const [open, setOpen] = useState(false)
  const [pendingId, setPendingId] = useState(selected?.id ?? '')

  useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!selected) return null
  const label = `${selected.account_number} · ${selected.property_address}`
  const countLabel = accounts.length === 1 ? t('accountsOne') : t('accountsOther', { count: String(accounts.length) })

  if (accounts.length < 2) {
    return (
      <div className="border-border flex min-h-tap items-center gap-3 rounded-md border px-3 py-2">
        <span className="text-primary">
          <PortalIcon name="droplet" size={20} />
        </span>
        <span className="min-w-0">
          <span className="block truncate font-medium">{label}</span>
          <span className="text-caption text-muted block">{countLabel}</span>
        </span>
      </div>
    )
  }

  return (
    <>
      <button
        type="button"
        className="border-border flex min-h-tap w-full items-center gap-3 rounded-md border px-3 py-2 text-left"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setPendingId(selected.id)
          setOpen(true)
        }}
      >
        <span className="text-primary">
          <PortalIcon name="droplet" size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{label}</span>
          <span className="text-caption text-muted block">{countLabel}</span>
        </span>
        <PortalIcon name="chevron" size={20} />
      </button>
      {open ? (
        <div className="scrim fixed inset-0 z-20 flex items-end justify-center p-4 sm:items-center">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="switch-account-title"
            className="bg-surface w-full max-w-[328px] rounded-lg p-4 shadow-dialog"
          >
            <h2 id="switch-account-title" className="text-title">
              {t('switchTitle')}
            </h2>
            <p className="text-muted mt-2">
              {t('allAccounts', { account: selected.account_number, name: customerName })}
            </p>
            <div className="mt-4 flex flex-col gap-2">
              {accounts.map((account) => (
                <label key={account.id} className="border-border flex min-h-tap items-center gap-3 rounded-md border px-3">
                  <input
                    type="radio"
                    name="portal-account"
                    value={account.id}
                    checked={pendingId === account.id}
                    onChange={() => setPendingId(account.id)}
                  />
                  <span>
                    {account.account_number} · {account.property_address}
                  </span>
                </label>
              ))}
            </div>
            <div className="mt-4 flex flex-col gap-2">
              <Button
                className="w-full"
                onClick={() => {
                  if (pendingId) onSelect(pendingId)
                  setOpen(false)
                }}
              >
                {t('useAccount')}
              </Button>
              <Button variant="secondary" className="w-full" onClick={() => setOpen(false)}>
                {t('cancel')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
