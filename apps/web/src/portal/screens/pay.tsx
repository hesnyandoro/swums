import { useRef, useState, type FormEvent } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router'
import type { PaymentIntent } from '@swums/api-contract'
import { useI18n } from '../../i18n'
import { Money } from '../../ui/money'
import { NumericInput } from '../../ui/numeric-input'
import { ErrorState, LoadingState } from '../../ui/states'
import { StatusBadge } from '../../ui/status-badge'
import { TextInput } from '../../ui/text-input'
import { createStkPush, PortalApiError } from '../api'
import { isForeignAccount } from '../access'
import { BalanceFigure } from '../balance'
import { usePortalCopy } from '../copy'
import { useDashboard, useIntent, usePortalAccount } from '../data'
import { formatLocalPhone, normalizeKenyanPhone } from '../phone'
import { presentIntent, type StkView } from '../intent'
import { payableWholeShillings, parseWholeShillings, withinBalance } from '../money'
import { useOnline } from '../online'
import { usePortal } from '../session'
import { PortalFrame, WideButton } from '../frame'
import { AccountSwitcher } from '../switcher'

export default function PayScreen() {
  const { intentId } = useParams()
  if (intentId) return <IntentScreen intentId={intentId} />
  return <PayForm />
}

function PayForm() {
  const { t } = usePortalCopy()
  const online = useOnline()
  const navigate = useNavigate()
  const { session } = usePortal()
  const { accounts, selected, setAccountId, customer, pending: accountsPending } = usePortalAccount()
  const dashboard = useDashboard(selected?.id ?? null)
  const [amount, setAmount] = useState('')
  const [phone, setPhone] = useState(() => (session ? formatLocalPhone(session.phoneE164) : ''))
  const [amountError, setAmountError] = useState<string | undefined>()
  const [phoneError, setPhoneError] = useState<string | undefined>()
  const [pending, setPending] = useState(false)
  const [seededAccountId, setSeededAccountId] = useState<string | null>(null)
  const lock = useRef(false)

  if (!online) {
    return (
      <PortalFrame title={t('payTitle')}>
        <p className="text-muted" role="status">
          {t('cantConnectDetail')}
        </p>
      </PortalFrame>
    )
  }
  if (!session) return null
  if (accountsPending || dashboard.isPending) return <LoadingState />
  if (!customer || !selected || dashboard.isError || !dashboard.data) {
    return (
      <ErrorState
        message={isForeignAccount(dashboard.error) ? t('accountUnavailable') : undefined}
        onRetry={() => void dashboard.refetch()}
      />
    )
  }

  const payable = payableWholeShillings(dashboard.data.balance)
  // Seed during render so the first committed form already shows the balance.
  // An effect left one paint with an empty amount, which the pay test raced.
  if (seededAccountId !== selected.id) {
    setSeededAccountId(selected.id)
    setAmount(payable ?? '')
  }

  async function submit() {
    if (!session || !selected || !payable || lock.current) return
    const normalized = normalizeKenyanPhone(phone)
    const whole = parseWholeShillings(amount)
    const nextPhoneError = normalized ? undefined : t('phoneInvalid')
    const nextAmountError = whole && withinBalance(whole, payable) ? undefined : t('amountInvalid')
    setPhoneError(nextPhoneError)
    setAmountError(nextAmountError)
    if (!normalized || !whole || nextAmountError) return
    lock.current = true
    setPending(true)
    try {
      const intent = await createStkPush(session.accessToken, selected.id, {
        amount_kes: whole,
        phone: normalized,
      })
      navigate(`/pay/${intent.id}`, { state: { phone: normalized } })
    } catch (caught) {
      lock.current = false
      setPending(false)
      setAmountError(caught instanceof PortalApiError && caught.code === 'RATE_LIMITED' ? t('payRateLimited') : t('payFailed'))
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    void submit()
  }

  return (
    <form onSubmit={onSubmit}>
      <PortalFrame
        title={t('payTitle')}
        footer={
          payable ? (
            <WideButton type="submit" loading={pending}>
              {t('sendPrompt')}
            </WideButton>
          ) : undefined
        }
      >
        <AccountSwitcher
          accounts={accounts}
          selected={selected}
          customerName={customer.name}
          onSelect={setAccountId}
        />
        <p className="text-label text-muted">{t('amountDue')}</p>
        <p className="text-display font-bold">
          <BalanceFigure balance={dashboard.data.balance} />
        </p>
        {payable ? (
          <>
            <NumericInput
              label={t('amount')}
              name="amount"
              value={amount}
              onChange={setAmount}
              helper={amountError ? undefined : t('amountHelp')}
              error={amountError}
            />
            <TextInput
              label={t('payPhone')}
              name="mpesa-phone"
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={setPhone}
              helper={phoneError ? undefined : t('payPhoneHelp')}
              error={phoneError}
            />
          </>
        ) : (
          <div>
            <h2 className="text-title">{t('nothingToPay')}</h2>
            <p className="text-muted">{t('nothingToPayDetail')}</p>
          </div>
        )}
      </PortalFrame>
    </form>
  )
}

function IntentScreen({ intentId }: { intentId: string }) {
  const intent = useIntent(intentId)
  const online = useOnline()
  const { t } = usePortalCopy()
  if (!online) {
    return (
      <PortalFrame title={t('payTitle')}>
        <p className="text-muted" role="status">
          {t('cantConnectDetail')}
        </p>
      </PortalFrame>
    )
  }
  if (intent.isPending) return <LoadingState />
  if (intent.isError || !intent.data) return <ErrorState onRetry={() => void intent.refetch()} />
  return <IntentStatus intent={intent.data} />
}

export function IntentStatus({ intent }: { intent: PaymentIntent }) {
  const { t } = usePortalCopy()
  const { formatKes } = useI18n()
  const navigate = useNavigate()
  const location = useLocation()
  const view = presentIntent(intent)
  const state = location.state as { phone?: string } | null
  const phone = state?.phone ? formatLocalPhone(state.phone) : t('payPhone')
  const copy = statusCopy(view)
  const retry = view === 'CANCELLED' || view === 'FAILED' || view === 'EXPIRED'

  return (
    <PortalFrame
      title={t('payTitle')}
      footer={
        <div className="flex flex-col gap-2">
          {retry ? <WideButton onClick={() => navigate('/pay')}>{t('tryAgain')}</WideButton> : null}
          <WideButton variant={retry ? 'secondary' : 'primary'} onClick={() => navigate('/')}>
            {t('backHome')}
          </WideButton>
        </div>
      }
    >
      <h2 className="text-title">{t(copy.title)}</h2>
      {view === 'PENDING' ? (
        <p>{t('checkPhoneDetail', { phone, amount: formatKes(intent.amount_kes) })}</p>
      ) : (
        <p>{t(copy.detail)}</p>
      )}
      {view === 'PENDING' ? <p className="text-muted">{t('waiting')}</p> : null}
      {view === 'CONFIRMED' && intent.payment_id ? (
        <p>
          {t('reference')} <span className="tabular-nums">{intent.payment_id}</span>
        </p>
      ) : null}
      <p className="tabular-nums">
        <Money amount={intent.amount_kes} />
      </p>
      <IntentBadge view={view} />
    </PortalFrame>
  )
}

function IntentBadge({ view }: { view: StkView }) {
  const status = badgeFor(view)
  if (!status) return null
  return <StatusBadge status={status} />
}

function badgeFor(view: StkView): 'PENDING' | 'CONFIRMING' | 'PAID' | 'FAILED' | null {
  if (view === 'PENDING') return 'PENDING'
  if (view === 'CONFIRMING') return 'CONFIRMING'
  if (view === 'CONFIRMED') return 'PAID'
  if (view === 'FAILED') return 'FAILED'
  return null
}

function statusCopy(view: StkView): { title: 'checkPhone' | 'confirmingTitle' | 'confirmedTitle' | 'cancelledTitle' | 'failedTitle' | 'expiredTitle'; detail: 'waiting' | 'confirmingDetail' | 'confirmedDetail' | 'cancelledDetail' | 'failedDetail' | 'expiredDetail' } {
  switch (view) {
    case 'PENDING':
      return { title: 'checkPhone', detail: 'waiting' }
    case 'CONFIRMING':
      return { title: 'confirmingTitle', detail: 'confirmingDetail' }
    case 'CONFIRMED':
      return { title: 'confirmedTitle', detail: 'confirmedDetail' }
    case 'CANCELLED':
      return { title: 'cancelledTitle', detail: 'cancelledDetail' }
    case 'FAILED':
      return { title: 'failedTitle', detail: 'failedDetail' }
    case 'EXPIRED':
      return { title: 'expiredTitle', detail: 'expiredDetail' }
  }
}
