import { useState } from 'react'
import { useNavigate } from 'react-router'
import { ErrorState, LoadingState } from '../../ui/states'
import { PortalApiError, unlinkPortalAccount } from '../api'
import { isRevokedSession } from '../access'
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
  const { auth, session, setSession, endSession } = usePortal()
  const { me, customer, accounts, pending } = usePortalAccount()
  const [confirm, setConfirm] = useState<'sign-out' | 'unlink' | null>(null)
  const [unlinkError, setUnlinkError] = useState<string | undefined>()
  const [unlinking, setUnlinking] = useState(false)

  if (!online) {
    return (
      <PortalFrame title={t('account')} showNav>
        <p className="text-muted" role="status">
          {t('cantConnectDetail')}
        </p>
      </PortalFrame>
    )
  }
  if (pending) return <LoadingState />
  if (me.isError || !customer || !session) return <ErrorState onRetry={() => void me.refetch()} />
  const accessToken = session.accessToken

  async function signOut() {
    try {
      await auth.signOut({ scope: 'local', accessToken })
    } catch {
      // The device still forgets the bearer. The server session expires on its own.
    }
    setSession(null)
    navigate('/')
  }

  async function unlink() {
    if (unlinking) return
    setUnlinking(true)
    setUnlinkError(undefined)
    try {
      await unlinkPortalAccount(accessToken)
      setSession(null)
      navigate('/')
    } catch (caught) {
      if (caught instanceof PortalApiError && (isRevokedSession(caught) || caught.status === 401 || caught.status === 403)) {
        endSession('revoked')
        navigate('/')
        return
      }
      setUnlinkError(t('unlinkFailed'))
      setUnlinking(false)
    }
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
          {accounts.map((account) => (
            <li key={account.id} className="flex min-h-tap flex-col justify-center px-3 py-2">
              <span className="font-medium">{account.account_number}</span>
              <span className="text-caption text-muted">{account.property_address}</span>
            </li>
          ))}
        </ul>
        <p>{t('unlinkCopy')}</p>
        {unlinkError ? (
          <p role="alert" className="text-failed-fg">
            {unlinkError}
          </p>
        ) : null}
        <WideButton variant="secondary" onClick={() => setConfirm('unlink')}>
          {t('unlinkAction')}
        </WideButton>
      </section>
      <WideButton variant="secondary" onClick={() => setConfirm('sign-out')}>
        {t('signOut')}
      </WideButton>
      {confirm ? (
        <div className="scrim fixed inset-0 z-20 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="account-confirm-title"
            className="bg-surface w-full max-w-[328px] rounded-lg p-4 shadow-dialog"
          >
            <h2 id="account-confirm-title" className="text-title">
              {confirm === 'unlink' ? t('unlinkTitle') : t('signOutTitle')}
            </h2>
            <p className="text-muted mt-2">{confirm === 'unlink' ? t('unlinkDetail') : t('signOutDetail')}</p>
            <div className="mt-4 flex flex-col gap-2">
              <WideButton
                loading={confirm === 'unlink' && unlinking}
                onClick={() => {
                  if (confirm === 'unlink') void unlink()
                  else void signOut()
                }}
              >
                {confirm === 'unlink' ? t('unlinkAction') : t('signOut')}
              </WideButton>
              <WideButton variant="secondary" onClick={() => setConfirm(null)}>
                {t('cancel')}
              </WideButton>
            </div>
          </div>
        </div>
      ) : null}
    </PortalFrame>
  )
}
