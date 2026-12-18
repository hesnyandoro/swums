import { useState } from 'react'
import { Button } from '../../ui/button'
import { OtpInput } from '../../ui/otp-input'
import { TextInput } from '../../ui/text-input'
import { usePortalCopy } from '../copy'
import { useCountdown } from '../countdown'
import { formatCountdown } from '../format'
import { PortalIcon } from '../icons'
import { formatLocalPhone, normalizeKenyanPhone } from '../phone'
import { useOnline } from '../online'
import { usePortal } from '../session'
import { OfflineScreen, PortalFrame, WideButton } from '../frame'

const RESEND_SECONDS = 60

export function SignInUnavailable() {
  const { t } = usePortalCopy()
  return (
    <PortalFrame title={t('signIn')}>
      <h2 className="text-title">{t('signInUnavailable')}</h2>
      <p>{t('signInUnavailableDetail')}</p>
    </PortalFrame>
  )
}

export default function SignInScreen() {
  const { t } = usePortalCopy()
  const { auth, setSession, signInEnabled, disableSignIn, notice } = usePortal()
  const online = useOnline()
  const [phone, setPhone] = useState('')
  const [phoneError, setPhoneError] = useState<string | undefined>()
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [sentTo, setSentTo] = useState('')
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState<string | undefined>()
  const [sendError, setSendError] = useState<string | undefined>()
  const [resendKey, setResendKey] = useState(0)
  const [pending, setPending] = useState(false)
  const left = useCountdown(RESEND_SECONDS, resendKey)

  if (!online) return <OfflineScreen title={t('signIn')} />

  if (!signInEnabled) return <SignInUnavailable />

  const sessionNotice =
    notice === 'revoked' ? t('sessionEnded') : notice === 'refresh' ? t('linkRefreshFailed') : undefined

  async function sendCode() {
    const normalized = normalizeKenyanPhone(phone)
    if (!normalized) {
      setPhoneError(t('phoneInvalid'))
      return
    }
    setPhoneError(undefined)
    setSendError(undefined)
    setPending(true)
    try {
      const result = await auth.requestCode(normalized)
      if (result === 'disabled') {
        disableSignIn()
        return
      }
      if (result === 'retry-later') {
        setSendError(t('codeRetry'))
        return
      }
      setSentTo(formatLocalPhone(normalized))
      setCode('')
      setCodeError(undefined)
      setResendKey((key) => key + 1)
      setStep('code')
    } finally {
      setPending(false)
    }
  }

  async function verify() {
    const normalized = normalizeKenyanPhone(phone)
    if (!normalized || code.length !== 6) return
    setPending(true)
    setCodeError(undefined)
    try {
      const result = await auth.verifyCode(normalized, code)
      if (!result.ok) {
        if (result.reason === 'disabled') {
          disableSignIn()
          return
        }
        setCodeError(result.reason === 'locked' ? t('codeLocked') : t('codeWrong'))
        return
      }
      setSession(result.session)
    } finally {
      setPending(false)
    }
  }

  if (step === 'code') {
    const waiting = left > 0
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void verify()
        }}
      >
        <PortalFrame
          title={t('enterCode')}
          footer={
            <WideButton type="submit" disabled={code.length !== 6} loading={pending}>
              {t('verify')}
            </WideButton>
          }
        >
          {sessionNotice ? (
            <p role="status">{sessionNotice}</p>
          ) : null}
          <p>{t('codeSent', { phone: sentTo })}</p>
          <OtpInput value={code} onChange={setCode} error={codeError} />
          <div className="flex flex-col items-start gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={waiting || pending}
              onClick={() => {
                void sendCode()
              }}
            >
              {waiting ? t('resendIn', { time: formatCountdown(left) }) : t('resend')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setStep('phone')
                setCode('')
                setCodeError(undefined)
              }}
            >
              {t('changeNumber')}
            </Button>
          </div>
          {sendError ? (
            <p role="alert" className="text-failed-fg">
              {sendError}
            </p>
          ) : null}
        </PortalFrame>
      </form>
    )
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void sendCode()
      }}
    >
      <PortalFrame
        title={t('signIn')}
        footer={
          <WideButton type="submit" loading={pending}>
            <PortalIcon name="send" size={20} />
            {t('sendCode')}
          </WideButton>
        }
      >
        <div className="flex flex-col items-center gap-2 pt-2 text-center">
          <span className="text-primary">
            <PortalIcon name="droplet" size={48} />
          </span>
          <p className="text-title font-medium">{t('payYourBill')}</p>
          <p className="text-muted">{t('payYourBillDetail')}</p>
        </div>
        {sessionNotice ? <p role="status">{sessionNotice}</p> : null}
        <TextInput
          label={t('phone')}
          value={phone}
          onChange={setPhone}
          type="tel"
          name="tel"
          autoComplete="tel"
          helper={phoneError ? undefined : t('phoneHelp')}
          error={phoneError}
        />
        {sendError ? (
          <p role="alert" className="text-failed-fg">
            {sendError}
          </p>
        ) : null}
      </PortalFrame>
    </form>
  )
}
