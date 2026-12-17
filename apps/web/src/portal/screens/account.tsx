import { useState } from 'react'
import { useNavigate } from 'react-router'
import { ErrorState, LoadingState } from '../../ui/states'
import { usePortalCopy } from '../copy'
import { usePortalAccount } from '../data'
import { formatLocalPhone } from '../phone'
import { PortalFrame, WideButton } from '../frame'
import { useOnline } from '../online'
import { usePortal } from '../session'

export default function AccountScreen() {
  const { t } = usePortalCopy()
  const online = useOnline()
  const navigate = useNavigate()
  const { auth, session, setSession } = usePortal()
  const { me, customer } = usePortalAccount()
  const [confirm, setConfirm] = useState(false)

  if (!online) {
    return (
      <PortalFrame title={t('account')} showNav>
        <p className="text-muted" role="status">
          {t('cantConnectDetail')}
        </p>
      </PortalFrame>
    )
  }
  if (me.isPending) return <LoadingState />
  if (me.isError || !customer || !session) return <ErrorState onRetry={() => void me.refetch()} />

  async function signOut() {
    await auth.signOut({ scope: 'local' })
    setSession(null)
    navigate('/')
  }

  return (
    <PortalFrame title={t('account')} showNav>
      <section className="border-border rounded-lg border p-4">
        <h2 className="text-title">{t('profile')}</h2>
        <dl className="mt-3 grid grid-cols-2 gap-y-2">
          <dt className="text-muted">{t('name')}</dt>
          <dd>{customer.name}</dd>
          <dt className="text-muted">{t('phone')}</dt>
          <dd className="tabular-nums">{formatLocalPhone(session.phoneE164)}</dd>
        </dl>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-title">{t('linkedAccounts')}</h2>
        <ul className="border-border divide-divider divide-y rounded-md border">
          {(me.data?.accounts ?? []).map((account) => (
            <li key={account.id} className="flex min-h-tap flex-col justify-center px-3 py-2">
              <span className="font-medium">{account.account_number}</span>
              <span className="text-caption text-muted">{account.property_address}</span>
            </li>
          ))}
        </ul>
        <p>{t('unlinkCopy')}</p>
      </section>
      <WideButton variant="secondary" onClick={() => setConfirm(true)}>
        {t('signOut')}
      </WideButton>
      {confirm ? (
        <div className="scrim fixed inset-0 z-20 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="sign-out-title" className="bg-surface w-full max-w-[328px] rounded-lg p-4 shadow-dialog">
            <h2 id="sign-out-title" className="text-title">
              {t('signOutTitle')}
            </h2>
            <p className="text-muted mt-2">{t('signOutDetail')}</p>
            <div className="mt-4 flex flex-col gap-2">
              <WideButton
                onClick={() => {
                  void signOut()
                }}
              >
                {t('signOut')}
              </WideButton>
              <WideButton variant="secondary" onClick={() => setConfirm(false)}>
                {t('cancel')}
              </WideButton>
            </div>
          </div>
        </div>
      ) : null}
    </PortalFrame>
  )
}
