import { Link, useNavigate, useParams } from 'react-router'
import { Money } from '../../ui/money'
import { EmptyState, ErrorState, LoadingState } from '../../ui/states'
import { StatusBadge } from '../../ui/status-badge'
import { isForeignAccount } from '../access'
import { usePortalCopy } from '../copy'
import { useInvoice, useInvoices, usePortalAccount } from '../data'
import { formatNairobiDate } from '../format'
import { PortalFrame, WideButton } from '../frame'
import { downloadInvoicePdf, invoicePdfPath } from '../api'
import { useOnline } from '../online'
import { usePortal } from '../session'
import { AccountSwitcher } from '../switcher'

export default function BillsScreen() {
  const { t, locale } = usePortalCopy()
  const online = useOnline()
  const { accounts, selected, setAccountId, customer, pending, me } = usePortalAccount()
  const invoices = useInvoices(selected?.id ?? null)

  if (!online) {
    return (
      <PortalFrame title={t('bills')} showNav>
        <p className="text-muted" role="status">
          {t('cantConnectDetail')}
        </p>
      </PortalFrame>
    )
  }
  if (pending || (selected && invoices.isPending)) return <LoadingState />
  if (me.isError || !customer || !selected) return <ErrorState onRetry={() => void me.refetch()} />

  const items = invoices.data?.items ?? []

  return (
    <PortalFrame title={t('bills')} showNav>
      <AccountSwitcher
        accounts={accounts}
        selected={selected}
        customerName={customer.name}
        onSelect={setAccountId}
      />
      {invoices.isError ? (
        <ErrorState
          message={isForeignAccount(invoices.error) ? t('accountUnavailable') : undefined}
          onRetry={() => void invoices.refetch()}
        />
      ) : null}
      {items.length === 0 && !invoices.isError ? (
        <EmptyState title={t('billsEmpty')} detail={t('billsEmptyDetail')} />
      ) : (
        <ul className="border-border divide-divider divide-y rounded-md border">
          {items.map((invoice) => (
            <li key={invoice.id}>
              <Link to={`/bills/${invoice.id}`} className="flex min-h-tap items-center justify-between gap-3 px-3 py-2">
                <span>
                  <span className="block font-medium">{invoice.billing_period}</span>
                  <span className="text-caption text-muted block">
                    {t('dueOn', { date: formatNairobiDate(invoice.due_date, locale) })}
                  </span>
                </span>
                <span className="flex flex-col items-end gap-1">
                  <Money amount={invoice.total_amount_kes} />
                  <StatusBadge status={invoice.payment_status} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </PortalFrame>
  )
}

export function InvoiceScreen() {
  const { invoiceId } = useParams()
  const { t, locale } = usePortalCopy()
  const online = useOnline()
  const navigate = useNavigate()
  const { session } = usePortal()
  const { selected } = usePortalAccount()
  const invoice = useInvoice(selected?.id ?? null, invoiceId)

  if (!online) {
    return (
      <PortalFrame title={t('billTitle')}>
        <p className="text-muted" role="status">
          {t('cantConnectDetail')}
        </p>
      </PortalFrame>
    )
  }
  if (invoice.isPending) return <LoadingState />
  if (invoice.isError || !invoice.data || !selected || !session) {
    return (
      <ErrorState
        message={isForeignAccount(invoice.error) ? t('accountUnavailable') : undefined}
        onRetry={() => void invoice.refetch()}
      />
    )
  }

  const bill = invoice.data
  const pdfHref = invoicePdfPath(selected.id, bill.id)

  return (
    <PortalFrame
      title={t('billTitle')}
      footer={<WideButton onClick={() => navigate('/pay')}>{t('payMpesa')}</WideButton>}
    >
      <StatusBadge status={bill.payment_status} />
      <dl className="border-border grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg border p-4">
        <dt className="text-muted">{t('period')}</dt>
        <dd className="text-right">{bill.billing_period}</dd>
        <dt className="text-muted">{t('dueLabel')}</dt>
        <dd className="text-right">{formatNairobiDate(bill.due_date, locale)}</dd>
        <dt className="text-muted">{t('total')}</dt>
        <dd className="text-right">
          <Money amount={bill.total_amount_kes} />
        </dd>
        <dt className="text-muted">{t('usage')}</dt>
        <dd className="text-right tabular-nums">{bill.usage_m3} m³</dd>
      </dl>
      <h2 className="text-title">{t('lines')}</h2>
      <ul className="border-border divide-divider divide-y rounded-md border">
        {bill.lines.map((line) => (
          <li key={line.id} className="flex min-h-tap items-center justify-between gap-3 px-3">
            <span>
              <span className="text-caption text-muted block">{line.line_type}</span>
              {line.description}
            </span>
            <Money amount={line.amount_kes} fractionDigits={2} />
          </li>
        ))}
      </ul>
      {bill.pdf_available ? (
        <a
          className="border-border inline-flex min-h-tap w-full items-center justify-center rounded-md border font-medium"
          href={pdfHref}
          onClick={(event) => {
            event.preventDefault()
            void downloadInvoicePdf(session.accessToken, selected.id, bill.id)
          }}
        >
          {t('downloadPdf')}
        </a>
      ) : null}
    </PortalFrame>
  )
}
