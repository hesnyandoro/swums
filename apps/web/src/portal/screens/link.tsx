import { useRef, useState } from 'react'
import { TextInput } from '../../ui/text-input'
import { linkPortalAccount, PortalApiError } from '../api'
import { isRevokedSession } from '../access'
import { usePortalCopy } from '../copy'
import { PortalFrame, WideButton } from '../frame'
import { isLinkedTokenFresh, linkAccountInOrder, SessionRefreshFailedError, SignOutFailedError } from '../link-account'
import { usePortal } from '../session'

export default function LinkScreen() {
  const { t } = usePortalCopy()
  const { auth, session, setSession, endSession, disableSignIn } = usePortal()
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
      let linkedAt: string | undefined
      await linkAccountInOrder({
        signOutOthers: () => auth.signOut({ scope: 'others', accessToken: session.accessToken }),
        link: async () => {
          const linked = await linkPortalAccount(session.accessToken, nextNumber)
          linkedAt = linked.linked_at
          return linked
        },
        refreshSession: async () => {
          const next = await auth.refreshSession(session)
          if (linkedAt && !isLinkedTokenFresh(next.issuedAt, linkedAt)) {
            throw new Error('iat is below floor(linked_at) - 2')
          }
          setSession(next)
        },
      })
    } catch (caught) {
      if (caught instanceof SignOutFailedError) {
        setError(t('linkSignOutFailed'))
      } else if (caught instanceof SessionRefreshFailedError) {
        endSession('refresh')
      } else if (caught instanceof PortalApiError && (caught.code === 'ALREADY_LINKED' || caught.status === 409)) {
        setError(t('linkAlready'))
      } else if (caught instanceof PortalApiError && caught.code === 'PHONE_MISMATCH') {
        setError(t('linkPhoneMismatch'))
      } else if (caught instanceof PortalApiError && caught.code === 'NOT_FOUND') {
        setError(t('linkNotFound'))
      } else if (caught instanceof PortalApiError && caught.code === 'RATE_LIMITED') {
        setError(t('linkRateLimited'))
      } else if (caught instanceof PortalApiError && (isRevokedSession(caught) || caught.code === 'NOT_LINKED')) {
        endSession('revoked')
      } else if (caught instanceof PortalApiError && caught.code === 'SIGNIN_DISABLED') {
        disableSignIn()
        setSession(null)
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
