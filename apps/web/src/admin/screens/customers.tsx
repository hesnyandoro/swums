import type { Customer, Customer360, LedgerEntry } from '@swums/api-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Alert, Button, DataTable, DateTime, EmptyState, ErrorState, Money, Select, Skeleton, TextInput } from '../../ui'
import { staffErrorKey } from '../errors'
import { formatNairobiDate, formatVolumeM3 } from '../rules'
import { useI18n } from '../../i18n'
import { useM3Text, type M3Key } from '../m3-copy'
import { StaffBadge } from '../badge'
import { createDataRights, getCustomer, listAccountLedger, listCustomers, type DataRightsResult } from '../m3-api'

const KINDS = ['ACCESS', 'CORRECTION', 'DELETION'] as const
type RightsKind = (typeof KINDS)[number]

const KIND_KEY: Record<RightsKind, M3Key> = {
  ACCESS: 'customers.kind.ACCESS',
  CORRECTION: 'customers.kind.CORRECTION',
  DELETION: 'customers.kind.DELETION',
}

export interface CustomersViewProps {
  phase: 'loading' | 'error' | 'ready'
  onRetry?: () => void
  customers: readonly Customer[]
  customer: Customer360 | null
  detailError: string | null
  ledger: readonly LedgerEntry[]
  ledgerAccountId: string | null
  rightsResult: DataRightsResult | null
  errorMessage: string | null
  busy?: boolean
  onSearch: (query: string) => void
  onOpen: (id: string) => void
  onLedger: (accountId: string) => void
  onDataRights: (input: { kind: RightsKind; reason: string; correction?: Record<string, string> }) => void
}

export function CustomersView({
  phase,
  onRetry,
  customers,
  customer,
  detailError,
  ledger,
  ledgerAccountId,
  rightsResult,
  errorMessage,
  busy = false,
  onSearch,
  onOpen,
  onLedger,
  onDataRights,
}: CustomersViewProps) {
  const t = useM3Text()
  const { locale } = useI18n()
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<RightsKind>('ACCESS')
  const [reason, setReason] = useState('')
  const [field, setField] = useState('')
  const [value, setValue] = useState('')
  if (phase === 'loading') return <Skeleton lines={6} />
  if (phase === 'error') return <ErrorState onRetry={onRetry} />

  const reasonOk = reason.trim().length >= 3

  return (
    <section className="flex flex-col gap-6">
      <header>
        <h2 className="text-title">{t('customers.title')}</h2>
        <p className="text-muted mt-1 max-w-prose">{t('customers.lede')}</p>
      </header>
      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault()
          onSearch(query.trim())
        }}
      >
        <div className="min-w-0 flex-1">
          <TextInput label={t('customers.searchLabel')} value={query} onChange={setQuery} name="q" />
        </div>
        <Button type="submit">{t('customers.search')}</Button>
      </form>
      {customers.length === 0 ? <EmptyState title={t('customers.empty')} /> : null}
      {customers.length > 0 ? (
        <DataTable
          rows={customers}
          getRowKey={(row) => row.id}
          filename="customers.csv"
          emptyTitle={t('customers.empty')}
          columns={[
            { id: 'name', header: t('customers.col.name'), text: (row) => row.name, cell: (row) => row.name },
            { id: 'phone', header: t('customers.col.phone'), text: (row) => row.phone, cell: (row) => row.phone },
            {
              id: 'status',
              header: t('customers.col.status'),
              text: (row) => row.status,
              cell: (row) => <StaffBadge status={row.status} />,
            },
            {
              id: 'open',
              header: t('customers.open'),
              sortable: false,
              text: () => '',
              cell: (row) => (
                <Button variant="secondary" onClick={() => onOpen(row.id)} disabled={busy}>
                  {t('customers.open')}
                </Button>
              ),
            },
          ]}
        />
      ) : null}

      {detailError ? <Alert tone="error">{detailError}</Alert> : null}
      {errorMessage ? <Alert tone="error">{errorMessage}</Alert> : null}
      {customer ? (
        <div className="flex flex-col gap-6">
          <header>
            <h3 className="text-title">{customer.name}</h3>
            <p>
              {t('customers.phone')}: {customer.phone}
            </p>
            <p>
              {t('customers.email')}: {customer.email ?? '—'}
            </p>
            <StaffBadge status={customer.status} />
          </header>

          <section aria-label={t('customers.properties')}>
            <h3 className="text-title">{t('customers.properties')}</h3>
            <ul className="mt-2 flex flex-col gap-2">
              {customer.properties.map((property) => (
                <li key={property.id} className="border-border rounded-md border p-3">
                  <p>{property.address}</p>
                  <p className="text-caption text-muted">{property.lr_number ?? property.id}</p>
                </li>
              ))}
            </ul>
          </section>

          <section aria-label={t('customers.accounts')}>
            <h3 className="text-title">{t('customers.accounts')}</h3>
            <ul className="mt-2 flex flex-col gap-2">
              {customer.accounts.map((account) => {
                const balance = customer.account_balances.find((row) => row.account_id === account.id)
                return (
                  <li key={account.id} className="border-border flex flex-wrap items-center justify-between gap-3 rounded-md border p-3">
                    <div>
                      <p className="font-medium">{account.account_number}</p>
                      <p className="text-caption text-muted">{account.property_address}</p>
                      <p>
                        {t('customers.balance')}: {balance ? <Money amount={balance.balance} fractionDigits={2} /> : '—'}
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      aria-pressed={ledgerAccountId === account.id}
                      onClick={() => onLedger(account.id)}
                    >
                      {t('customers.showLedger')}
                    </Button>
                  </li>
                )
              })}
            </ul>
          </section>

          {ledgerAccountId ? (
            <section aria-label={t('customers.ledger')}>
              <h3 className="text-title">{t('customers.ledger')}</h3>
              <DataTable
                rows={ledger}
                getRowKey={(row) => row.id}
                filename="ledger.csv"
                columns={[
                  { id: 'type', header: t('customers.ledger'), text: (row) => row.entry_type, cell: (row) => row.entry_type },
                  {
                    id: 'amount',
                    header: t('customers.balance'),
                    text: (row) => row.amount_kes,
                    cell: (row) => <Money amount={row.amount_kes} fractionDigits={2} />,
                  },
                  {
                    id: 'running',
                    header: t('customers.balance'),
                    text: (row) => row.running_balance,
                    cell: (row) => <Money amount={row.running_balance} fractionDigits={2} />,
                  },
                  {
                    id: 'when',
                    header: t('dash.col.since'),
                    text: (row) => row.posted_at,
                    cell: (row) => <DateTime value={new Date(row.posted_at)} />,
                  },
                ]}
              />
            </section>
          ) : null}

          <section aria-label={t('customers.meters')}>
            <h3 className="text-title">{t('customers.meters')}</h3>
            <ul className="mt-2 flex flex-col gap-1">
              {customer.meters.map((meter) => (
                <li key={meter.id} className="min-h-tap flex flex-wrap items-center gap-3">
                  <span>{meter.serial_number}</span>
                  <span className="tabular-nums">{formatVolumeM3(meter.initial_reading_m3)}</span>
                  <StaffBadge status={meter.status} />
                </li>
              ))}
            </ul>
          </section>

          <section aria-label={t('customers.readings')}>
            <h3 className="text-title">{t('customers.readings')}</h3>
            <ul className="mt-2 flex flex-col gap-1">
              {customer.recent_readings.map((reading) => (
                <li key={reading.id} className="min-h-tap flex flex-wrap items-center gap-3">
                  <span className="tabular-nums">{formatVolumeM3(reading.reading_value) ?? '—'}</span>
                  <span>{formatNairobiDate(reading.reading_date, locale)}</span>
                  <StaffBadge status={reading.status} />
                </li>
              ))}
            </ul>
          </section>

          <section aria-label={t('customers.invoices')}>
            <h3 className="text-title">{t('customers.invoices')}</h3>
            <ul className="mt-2 flex flex-col gap-1">
              {customer.invoices.map((invoice) => (
                <li key={invoice.id} className="min-h-tap flex flex-wrap items-center gap-3">
                  <span>{invoice.invoice_number}</span>
                  <Money amount={invoice.total_amount_kes} />
                  <StaffBadge status={invoice.payment_status} />
                </li>
              ))}
            </ul>
          </section>

          <section aria-label={t('customers.payments')}>
            <h3 className="text-title">{t('customers.payments')}</h3>
            <ul className="mt-2 flex flex-col gap-1">
              {customer.payments.map((payment) => (
                <li key={payment.id} className="min-h-tap flex flex-wrap items-center gap-3">
                  <span>{payment.transaction_ref ?? payment.method}</span>
                  <Money amount={payment.amount_kes} />
                  <StaffBadge status={payment.status} />
                </li>
              ))}
            </ul>
          </section>

          <section aria-label={t('customers.notes')}>
            <h3 className="text-title">{t('customers.notes')}</h3>
            {customer.audit_entries.length === 0 ? <p>{t('customers.noNotes')}</p> : null}
            <ul className="mt-2 flex flex-col gap-2">
              {customer.audit_entries.map((entry) => (
                <li key={entry.id} className="border-border rounded-md border p-3">
                  <p className="font-medium">{entry.action}</p>
                  <p className="text-caption text-muted">
                    {entry.actor ?? entry.actor_kind} · <DateTime value={new Date(entry.occurred_at)} />
                  </p>
                  {entry.reason ? <p>{entry.reason}</p> : null}
                </li>
              ))}
            </ul>
          </section>

          <form
            aria-label={t('customers.rights')}
            className="flex max-w-xl flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              if (!reasonOk) return
              const correction =
                kind === 'CORRECTION' && field.trim() && value.trim()
                  ? { [field.trim()]: value.trim() }
                  : undefined
              onDataRights({ kind, reason: reason.trim(), correction })
            }}
          >
            <h3 className="text-title">{t('customers.rights')}</h3>
            <Select
              label={t('customers.kind')}
              value={kind}
              onChange={(next) => {
                if (next === 'ACCESS' || next === 'CORRECTION' || next === 'DELETION') setKind(next)
              }}
              options={KINDS.map((item) => ({ value: item, label: t(KIND_KEY[item]) }))}
            />
            <TextInput label={t('customers.reason')} value={reason} onChange={setReason} name="reason" />
            {kind === 'CORRECTION' ? (
              <>
                <TextInput label={t('customers.field')} value={field} onChange={setField} name="field" />
                <TextInput label={t('customers.value')} value={value} onChange={setValue} name="value" />
              </>
            ) : null}
            <Button type="submit" disabled={!reasonOk || busy}>
              {t('customers.submitRights')}
            </Button>
          </form>
          {rightsResult ? (
            <Alert tone="success">
              {rightsResult.kind} {rightsResult.request_id}
            </Alert>
          ) : null}
          {rightsResult?.export ? (
            <section aria-label={t('customers.export')}>
              <h3 className="text-title">{t('customers.export')}</h3>
              <pre className="bg-surface-alt overflow-x-auto rounded-md p-3 text-base">{JSON.stringify(rightsResult.export, null, 2)}</pre>
            </section>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

export default function CustomersPage() {
  const t = useM3Text()
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [ledgerAccountId, setLedgerAccountId] = useState<string | null>(null)
  const [rightsResult, setRightsResult] = useState<DataRightsResult | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const list = useQuery({ queryKey: ['admin', 'customers', query], queryFn: () => listCustomers(query || undefined) })
  const detail = useQuery({
    queryKey: ['admin', 'customers', selectedId],
    queryFn: () => getCustomer(selectedId!),
    enabled: Boolean(selectedId),
  })
  const ledger = useQuery({
    queryKey: ['admin', 'ledger', ledgerAccountId],
    queryFn: () => listAccountLedger(ledgerAccountId!),
    enabled: Boolean(ledgerAccountId),
  })
  const rights = useMutation({
    mutationFn: (input: { kind: RightsKind; reason: string; correction?: Record<string, string> }) =>
      createDataRights(selectedId!, input),
    onSuccess: (result) => {
      setRightsResult(result)
      setErrorMessage(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'customers', selectedId] })
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const phase = list.isError ? 'error' : !list.data ? 'loading' : 'ready'

  return (
    <CustomersView
      phase={phase}
      onRetry={() => void list.refetch()}
      customers={list.data?.items ?? []}
      customer={detail.data ?? null}
      detailError={detail.isError ? t(staffErrorKey(detail.error)) : null}
      ledger={ledger.data?.items ?? []}
      ledgerAccountId={ledgerAccountId}
      rightsResult={rightsResult}
      errorMessage={errorMessage}
      busy={rights.isPending}
      onSearch={(next) => {
        setQuery(next)
        setSelectedId(null)
        setLedgerAccountId(null)
        setRightsResult(null)
      }}
      onOpen={(id) => {
        setSelectedId(id)
        setLedgerAccountId(null)
        setRightsResult(null)
        setErrorMessage(null)
      }}
      onLedger={setLedgerAccountId}
      onDataRights={(input) => rights.mutate(input)}
    />
  )
}
