import { useNavigate } from 'react-router'
import { Money } from '../../ui/money'
import { ErrorState, LoadingState } from '../../ui/states'
import { StatusBadge } from '../../ui/status-badge'
import { isForeignAccount } from '../access'
import { BalanceFigure } from '../balance'
import { usePortalCopy } from '../copy'
import { useDashboard, useInvoices, usePortalAccount } from '../data'
import { formatNairobiDate } from '../format'
import { PortalFrame, WideButton } from '../frame'
import { payableWholeShillings } from '../money'
import { useOnline } from '../online'
import { AccountSwitcher } from '../switcher'

function paymentBadge(status: 'UNPAID' | 'PARTIAL' | 'PAID', dueDate: string): 'UNPAID' | 'PARTIAL' | 'PAID' | 'OVERDUE' {
  if (status === 'UNPAID' && dueDate < nairobiToday()) return 'OVERDUE'
  return status
}

function nairobiToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(),
  )
}

export default function DashboardScreen() {
  const { t, locale } = usePortalCopy()
  const online = useOnline()
  const navigate = useNavigate()
  const { me, accounts, selected, setAccountId, customer, pending } = usePortalAccount()
  const dashboard = useDashboard(selected?.id ?? null)
  const invoices = useInvoices(selected?.id ?? null)

  if (!online) {
    return (
      <PortalFrame title={t('home')} showNav>
        <p className="text-muted" role="status">
          {t('cantConnectDetail')}
        </p>
      </PortalFrame>
    )
  }

  if (pending || dashboard.isPending) return <LoadingState />
  if (me.isError || !customer || !selected) {
    return <ErrorState onRetry={() => void me.refetch()} />
  }
  if (dashboard.isError || !dashboard.data) {
    return (
      <PortalFrame title={t('home')} showNav>
        <AccountSwitcher accounts={accounts} selected={selected} customerName={customer.name} onSelect={setAccountId} />
        <ErrorState
          message={isForeignAccount(dashboard.error) ? t('accountUnavailable') : undefined}
          onRetry={() => void dashboard.refetch()}
        />
      </PortalFrame>
    )
  }

  const balance = dashboard.data.balance
  const payable = payableWholeShillings(balance)
  const bill = invoices.data?.items[0]
  const last = dashboard.data.last_payment

  return (
    <PortalFrame title={t('home')} showNav>
      <AccountSwitcher
        accounts={accounts}
        selected={selected}
        customerName={customer.name}
        onSelect={setAccountId}
      />
      <section className="border-border flex flex-col gap-3 rounded-lg border p-4">
        <h2 className="text-label text-muted">{t('amountDue')}</h2>
        <p className="text-display font-bold">
          <BalanceFigure balance={balance} />
        </p>
        {bill ? (
          <p className="text-muted">
            {t('currentBill')} · {bill.billing_period} · {t('dueOn', { date: formatNairobiDate(bill.due_date, locale) })}
          </p>
        ) : null}
        {bill ? <StatusBadge status={paymentBadge(bill.payment_status, bill.due_date)} /> : null}
        {payable ? (
          <WideButton onClick={() => navigate('/pay')}>{t('payMpesa')}</WideButton>
        ) : (
          <p>{t('nothingToPayDetail')}</p>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-title">{t('latest')}</h2>
        <div className="border-border rounded-md border">
          <div className="flex min-h-tap items-center justify-between gap-3 px-3">
            <span>{t('lastPayment')}</span>
            {last ? (
              <span className="tabular-nums">
                <Money amount={last.amount_kes} />
              </span>
            ) : (
              <span className="text-muted">{t('noLastPayment')}</span>
            )}
          </div>
          {dashboard.data.usage[0] ? (
            <div className="border-divider flex min-h-tap items-center justify-between gap-3 border-t px-3">
              <span>{t('usage')}</span>
              <span className="tabular-nums">
                {dashboard.data.usage[0].billing_period} · {dashboard.data.usage[0].usage_m3} m³
              </span>
            </div>
          ) : null}
        </div>
      </section>
    </PortalFrame>
  )
}
