import { useRef, useState } from 'react'
import { TextInput } from '../../ui/text-input'
import { linkPortalAccount, PortalApiError } from '../api'
import { usePortalCopy } from '../copy'
import { PortalFrame, WideButton } from '../frame'
import { linkAccountInOrder, SignOutFailedError } from '../link-account'
import { usePortal } from '../session'

export default function LinkScreen() {
  const { t } = usePortalCopy()
  const { auth, session, setSession } = usePortal()
  const [accountNumber, setAccountNumber] = useState('')
  const [error, setError] = useState<string | undefined>()
  const [pending, setPending] = useState(false)
  const lock = useRef(false)

  async function submit() {
    if (!session || lock.current) return
    const nextNumber = accountNumber.trim().toUpperCase()
    if (!nextNumber) {
      setError(t('linkNotFound'))
      return
    }
    lock.current = true
    setPending(true)
    setError(undefined)
    try {
      await linkAccountInOrder({
        signOutOthers: () => auth.signOut({ scope: 'others' }),
        link: () => linkPortalAccount(session.accessToken, nextNumber),
        refreshSession: async () => {
          const next = await auth.refreshSession(session)
          setSession(next)
        },
      })
    } catch (caught) {
      if (caught instanceof SignOutFailedError) {
        setError(t('linkSignOutFailed'))
      } else if (caught instanceof PortalApiError && caught.code === 'ALREADY_LINKED') {
        setError(t('linkAlready'))
      } else if (caught instanceof PortalApiError && caught.code === 'NOT_FOUND') {
        setError(t('linkNotFound'))
      } else if (caught instanceof PortalApiError && caught.code === 'RATE_LIMITED') {
        setError(t('linkRateLimited'))
      } else {
        setError(t('linkFailed'))
      }
    } finally {
      lock.current = false
      setPending(false)
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <PortalFrame
        title={t('linkTitle')}
        footer={
          <WideButton type="submit" loading={pending}>
            {t('linkAction')}
          </WideButton>
        }
      >
        <p>{t('linkHelp')}</p>
        <p>{t('linkRelink')}</p>
        <TextInput
          label={t('accountNumber')}
          name="account-number"
          value={accountNumber}
          onChange={setAccountNumber}
          autoComplete="off"
          error={error}
        />
      </PortalFrame>
    </form>
  )
}
