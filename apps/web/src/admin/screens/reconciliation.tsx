import type { Payment } from '@swums/api-contract'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useI18n } from '../../i18n'
import { Button, DataTable, EmptyState, ErrorState, Money, Skeleton, StatusBadge, TextInput } from '../../ui'
import { getReconciliation, importStatement, listPayments, type Reconciliation, type ReconciliationDifference } from '../api'
import { formatNairobiDate, isIsoDate, parseStatementCsv, paymentMatchBadge, visibleDifferences, type StatementPreviewRow } from '../rules'
import { useAdminText } from '../text'

export interface ReconciliationViewProps {
  phase: 'loading' | 'error' | 'ready'
  payments: readonly Payment[]
  differences: readonly ReconciliationDifference[]
  statement: Reconciliation['statement'] | null
  preview: readonly StatementPreviewRow[]
  coveredThrough: string
  importing?: boolean
  onRetry?: () => void
  onCoveredThrough: (value: string) => void
  onFile: (csv: string) => void
  onImport: () => void
}

export function ReconciliationView({
  phase,
  payments,
  differences,
  statement,
  preview,
  coveredThrough,
  importing = false,
  onRetry,
  onCoveredThrough,
  onFile,
  onImport,
}: ReconciliationViewProps) {
  const t = useAdminText()
  const { locale } = useI18n()
  const shownDifferences = visibleDifferences(differences)
  const differenceRefs = statement ? new Set(shownDifferences.map((row) => row.transaction_ref)) : null
  const paymentRows = payments.flatMap((payment) => {
    const badge = paymentMatchBadge(payment.method, payment.transaction_ref, differenceRefs)
    if (!badge) return []
    return [{ ...payment, badge }]
  })

  if (phase === 'loading') return <Skeleton lines={6} />
  if (phase === 'error') return <ErrorState onRetry={onRetry} />

  return (
    <section className="flex flex-col gap-4">
      <header>
        <h2 className="text-title">{t('recon.title')}</h2>
        <p className="text-muted mt-1 max-w-prose">{t('recon.lede')}</p>
      </header>
      <p className="text-caption text-muted max-w-prose">{t('recon.excluded')}</p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (!isIsoDate(coveredThrough) || preview.length === 0) return
          onImport()
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-label">{t('recon.file')}</span>
          <input
            type="file"
            accept=".csv,text/csv"
            aria-label={t('recon.file')}
            className="border-border bg-surface block min-h-tap w-full rounded-md border px-3 py-2 text-base"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (!file) {
                onFile('')
                return
              }
              void file.text().then(onFile)
            }}
          />
        </label>
        <TextInput
          label={t('recon.covered')}
          name="covered_through"
          value={coveredThrough}
          onChange={onCoveredThrough}
          helper={t('recon.coveredHelp')}
          placeholder="2027-01-15"
        />
        <Button type="submit" disabled={!isIsoDate(coveredThrough) || preview.length === 0} loading={importing}>
          {t('recon.import')}
        </Button>
      </form>

      {statement ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="border-border rounded-md border p-3">
            <p className="text-title">{formatNairobiDate(statement.covered_through, locale)}</p>
            <p className="text-caption text-muted">{t('recon.kpi.covered')}</p>
          </div>
          <div className="border-border rounded-md border p-3">
            <p className="text-title tabular-nums">{statement.row_count}</p>
            <p className="text-caption text-muted">{t('recon.kpi.rows')}</p>
          </div>
          <div className="border-border rounded-md border p-3">
            <p className="text-title tabular-nums">{shownDifferences.length}</p>
            <p className="text-caption text-muted">{t('recon.kpi.differences')}</p>
          </div>
        </div>
      ) : null}

      {preview.length > 0 ? (
        <div>
          <h2 className="text-title mb-2">{t('recon.preview')}</h2>
          <ul className="flex flex-col gap-2">
            {preview.map((row) => (
              <li key={`${row.method}-${row.transaction_ref}`} data-testid={`preview-${row.transaction_ref}`} className="flex min-h-tap flex-wrap items-center gap-3">
                <span>{row.transaction_ref}</span>
                <span>{row.method}</span>
                {/^(0|[1-9][0-9]*)$/.test(row.amount_kes) ? <Money amount={row.amount_kes} /> : row.amount_kes}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <h2 className="text-title">{t('recon.differences')}</h2>
      {shownDifferences.length === 0 ? (
        <EmptyState title={t('recon.emptyDifferences')} />
      ) : (
        <ul className="flex flex-col gap-2">
          {shownDifferences.map((row) => (
            <li key={`${row.side}-${row.transaction_ref}`} data-testid={`difference-${row.transaction_ref}`} className="flex min-h-tap flex-wrap items-center gap-3">
              <span>{row.transaction_ref}</span>
              <span>{row.method}</span>
              <Money amount={row.amount_kes} />
              <StatusBadge status="NOT_RECONCILED" />
            </li>
          ))}
        </ul>
      )}

      <DataTable
        rows={paymentRows}
        getRowKey={(row) => row.id}
        filename="reconciliation.csv"
        emptyTitle={t('recon.emptyPayments')}
        columns={[
          { id: 'ref', header: t('recon.col.ref'), text: (row) => row.transaction_ref ?? '', cell: (row) => row.transaction_ref ?? '—' },
          { id: 'method', header: t('recon.col.method'), text: (row) => row.method, cell: (row) => row.method },
          {
            id: 'amount',
            header: t('recon.col.amount'),
            align: 'end',
            text: (row) => row.amount_kes,
            cell: (row) => <Money amount={row.amount_kes} />,
          },
          {
            id: 'paid',
            header: t('recon.col.paid'),
            text: (row) => formatNairobiDate(row.paid_at.slice(0, 10), locale),
            cell: (row) => formatNairobiDate(row.paid_at.slice(0, 10), locale),
          },
          {
            id: 'status',
            header: t('recon.col.status'),
            text: (row) => row.badge,
            cell: (row) => (
              <span data-testid={`payment-${row.transaction_ref ?? row.id}`}>
                <StatusBadge status={row.badge} />
              </span>
            ),
          },
        ]}
      />
    </section>
  )
}

export default function ReconciliationPage() {
  const payments = useQuery({ queryKey: ['admin', 'payments'], queryFn: listPayments })
  const [csv, setCsv] = useState('')
  const [coveredThrough, setCoveredThrough] = useState('2027-01-15')
  const [result, setResult] = useState<Reconciliation | null>(null)
  const preview = useMemo(() => parseStatementCsv(csv), [csv])
  const imported = useMutation({
    mutationFn: async () => {
      const statement = await importStatement(csv, coveredThrough)
      return getReconciliation(statement.id)
    },
    onSuccess: setResult,
  })
  const phase = payments.isError ? 'error' : !payments.data ? 'loading' : 'ready'

  return (
    <ReconciliationView
      phase={phase}
      payments={payments.data?.items ?? []}
      differences={result?.differences ?? []}
      statement={result?.statement ?? null}
      preview={preview}
      coveredThrough={coveredThrough}
      importing={imported.isPending}
      onRetry={() => void payments.refetch()}
      onCoveredThrough={setCoveredThrough}
      onFile={setCsv}
      onImport={() => imported.mutate()}
    />
  )
}
