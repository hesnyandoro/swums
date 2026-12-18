import { DateTime, Money } from '../../ui/money'
import { EmptyState, ErrorState, LoadingState } from '../../ui/states'
import { StatusBadge } from '../../ui/status-badge'
import { isForeignAccount } from '../access'
import { usePortalCopy } from '../copy'
import { usePortalAccount, useReceipts } from '../data'
import { PortalFrame } from '../frame'
import { useOnline } from '../online'
import { AccountSwitcher } from '../switcher'

function receiptBadge(status: 'UNMATCHED' | 'CONFIRMED' | 'REVERSED'): 'UNMATCHED' | 'PAID' | 'REVERSED' {
  if (status === 'CONFIRMED') return 'PAID'
  return status
}

export default function PaymentsScreen() {
  const { t } = usePortalCopy()
  const online = useOnline()
  const { accounts, selected, setAccountId, customer, pending, me } = usePortalAccount()
  const receipts = useReceipts(selected?.id ?? null)

  if (!online) {
    return (
      <PortalFrame title={t('payments')} showNav>
        <p className="text-muted" role="status">
          {t('cantConnectDetail')}
        </p>
      </PortalFrame>
    )
  }
  if (pending || (selected && receipts.isPending)) return <LoadingState />
  if (me.isError || !customer || !selected) return <ErrorState onRetry={() => void me.refetch()} />

  const items = receipts.data?.items ?? []

  return (
    <PortalFrame title={t('payments')} showNav>
      <AccountSwitcher
        accounts={accounts}
        selected={selected}
        customerName={customer.name}
        onSelect={setAccountId}
      />
      {receipts.isError ? (
        <ErrorState
          message={isForeignAccount(receipts.error) ? t('accountUnavailable') : undefined}
          onRetry={() => void receipts.refetch()}
        />
      ) : null}
      {items.length === 0 && !receipts.isError ? (
        <EmptyState title={t('paymentsEmpty')} detail={t('paymentsEmptyDetail')} />
      ) : (
        <ul className="border-border divide-divider divide-y rounded-md border">
          {items.map((receipt) => (
            <li key={receipt.payment_id} className="flex min-h-tap flex-col justify-center gap-1 px-3 py-2">
              <span className="flex items-center justify-between gap-3">
                <Money amount={receipt.amount_kes} />
                <StatusBadge status={receiptBadge(receipt.status)} />
              </span>
              <span className="text-caption text-muted flex flex-wrap gap-x-3">
                <span>{receipt.method}</span>
                {receipt.transaction_ref ? <span>{receipt.transaction_ref}</span> : null}
                <DateTime value={new Date(receipt.paid_at)} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </PortalFrame>
  )
}
