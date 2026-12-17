import type { BillingRun } from '@swums/api-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useI18n } from '../../i18n'
import {
  Banner,
  BillingRunStepper,
  Button,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorState,
  Money,
  Skeleton,
  StatusBadge,
  TextInput,
  type BadgeStatus,
} from '../../ui'
import {
  approveBillingRun,
  calculateBillingRun,
  cancelBillingRun,
  createBillingRun,
  dispatchBillingRun,
  getAdminDashboard,
  getAdminMe,
  listBillingRunItems,
  listBillingRuns,
  listInvoices,
  postBillingRun,
  preferRun,
  type InvoiceRow,
  type RunItem,
} from '../api'
import { assessDumpGate, approvalDecision, billingStep, formatDumpAge, formatPeriod, isBillingPeriod, sumShillings } from '../rules'
import type { AdminKey } from '../copy'
import { useAdminText } from '../text'

function ledeKey(status: BillingRun['status']): AdminKey {
  switch (status) {
    case 'DRAFT':
      return 'billing.lede.draft'
    case 'CALCULATING':
      return 'billing.lede.calculating'
    case 'CALCULATED':
      return 'billing.lede.calculated'
    case 'APPROVED':
      return 'billing.lede.approved'
    case 'POSTED':
      return 'billing.lede.posted'
    case 'DISPATCHED':
      return 'billing.lede.dispatched'
    case 'FAILED':
      return 'billing.lede.failed'
    case 'CANCELLED':
      return 'billing.lede.cancelled'
  }
}

const ITEM_BADGE: Record<RunItem['status'], BadgeStatus> = {
  OK: 'APPROVED',
  SKIPPED_NEEDS_READING: 'PENDING',
  ERROR: 'FAILED',
}

export interface BillingPreviewRow {
  key: string
  account: string
  invoice: string
  amount: string | null
  status: RunItem['status']
  note: string
}

export function previewRows(items: readonly RunItem[], invoices: readonly InvoiceRow[]): BillingPreviewRow[] {
  return items.map((item) => {
    const invoice = invoices.find((row) => row.id === item.invoice_id || row.account_id === item.account_id)
    return {
      key: item.account_id,
      account: item.account_number,
      invoice: invoice?.invoice_number ?? '',
      amount: invoice?.total_amount_kes ?? null,
      status: item.status,
      note: item.message ?? '',
    }
  })
}

export interface BillingRunViewProps {
  phase: 'loading' | 'error' | 'empty' | 'ready'
  onRetry?: () => void
  run: BillingRun | null
  rows: readonly BillingPreviewRow[]
  meEmail: string
  adminCount: number
  verifiedDumpAt: string | null
  now: Date
  busy?: boolean
  serverBlocked?: boolean
  onCreate: (period: string) => void
  onCalculate: () => void
  onRecalculate: () => void
  onApprove: () => void
  onPost: (reason: string | null) => void
  onDispatch: () => void
  onCancel: (reason: string) => void
}

export function BillingRunView({
  phase,
  onRetry,
  run,
  rows,
  meEmail,
  adminCount,
  verifiedDumpAt,
  now,
  busy = false,
  serverBlocked = false,
  onCreate,
  onCalculate,
  onRecalculate,
  onApprove,
  onPost,
  onDispatch,
  onCancel,
}: BillingRunViewProps) {
  const t = useAdminText()
  const { locale } = useI18n()
  const [period, setPeriod] = useState('2026-12')
  const [dialog, setDialog] = useState<'override' | 'cancel' | null>(null)
  const gate = assessDumpGate(verifiedDumpAt, now)
  const fresh = gate.fresh && !serverBlocked
  const approval = run ? approvalDecision({ adminCount, initiatedBy: run.initiated_by, currentEmail: meEmail }) : null
  const total = sumShillings(rows.flatMap((row) => (row.amount ? [row.amount] : [])))

  if (phase === 'loading') return <Skeleton lines={6} />
  if (phase === 'error') return <ErrorState onRetry={onRetry} />
  if (phase === 'empty' || !run) {
    return (
      <section className="flex max-w-xl flex-col gap-4">
        <h2 className="text-title">{t('nav.billing')}</h2>
        <EmptyState title={t('billing.empty')} detail={t('billing.emptyDetail')} />
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (!isBillingPeriod(period)) return
            onCreate(period)
          }}
        >
          <TextInput label={t('billing.period')} name="billing_period" value={period} onChange={setPeriod} />
          <Button type="submit" disabled={!isBillingPeriod(period) || busy} loading={busy}>
            {t('billing.create')}
          </Button>
        </form>
      </section>
    )
  }

  const step = billingStep(run.status)
  const canCancel = run.status === 'DRAFT' || run.status === 'CALCULATING' || run.status === 'CALCULATED' || run.status === 'APPROVED'

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-title">
            {t('nav.billing')} · {formatPeriod(run.billing_period, locale)}
          </h2>
          <p className="text-muted mt-1 max-w-prose">{t(ledeKey(run.status))}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {run.status === 'DRAFT' ? (
            <Button onClick={onCalculate} loading={busy}>{t('billing.start')}</Button>
          ) : null}
          {run.status === 'CALCULATED' ? (
            <>
              <Button variant="danger" onClick={() => setDialog('cancel')}>{t('billing.cancel')}</Button>
              <Button variant="secondary" onClick={onRecalculate} loading={busy}>{t('billing.recalculate')}</Button>
              <Button onClick={onApprove} disabled={!approval?.allowed || busy}>{t('billing.approve')}</Button>
            </>
          ) : null}
          {run.status === 'APPROVED' ? (
            <>
              <Button onClick={() => onPost(null)} disabled={!fresh || busy}>{t('billing.post')}</Button>
              {fresh ? null : (
                <Button variant="danger" onClick={() => setDialog('override')}>{t('billing.override')}</Button>
              )}
            </>
          ) : null}
          {run.status === 'POSTED' ? <Button onClick={onDispatch} loading={busy}>{t('billing.dispatch')}</Button> : null}
          {canCancel && run.status !== 'CALCULATED' ? (
            <Button variant="secondary" onClick={() => setDialog('cancel')}>{t('billing.cancel')}</Button>
          ) : null}
        </div>
      </header>

      <div role="group" aria-label={t('billing.steps')}>
        <BillingRunStepper current={step.current} problem={step.problem} />
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label={t('billing.kpi.ok')} value={String(run.counts.ok)} />
        <Kpi label={t('billing.kpi.skipped')} value={String(run.counts.skipped_needs_reading)} />
        <Kpi label={t('billing.kpi.errors')} value={String(run.counts.error)} />
        <Kpi label={t('billing.kpi.total')} value={total} money />
      </div>

      {run.status === 'APPROVED' ? (
        fresh ? (
          <Banner tone="success">
            {t('billing.dumpFresh')} <span className="tabular-nums">{formatDumpAge(gate.ageMs, locale)}</span>
          </Banner>
        ) : (
          <Banner tone="error">
            <p className="font-medium">{t('billing.dumpTitle')}</p>
            <p>
              {t('billing.dumpBody')} <span className="tabular-nums">{formatDumpAge(gate.ageMs, locale)}</span>
            </p>
          </Banner>
        )
      ) : null}
      {run.status === 'FAILED' ? <Banner tone="error">{t('billing.lede.failed')}</Banner> : null}
      {run.status === 'CANCELLED' ? <Banner tone="warning">{t('billing.lede.cancelled')}</Banner> : null}
      {run.status === 'CALCULATED' && approval ? (
        <p data-testid="approval-mode">
          {approval.mode === 'single' ? t('billing.singleAdmin') : approval.allowed ? t('billing.multiAllowed') : t('billing.multiBlocked')}
        </p>
      ) : null}

      <DataTable
        columns={[
          { id: 'account', header: t('billing.col.account'), text: (row) => row.account, cell: (row) => row.account },
          { id: 'invoice', header: t('billing.col.invoice'), text: (row) => row.invoice, cell: (row) => row.invoice || t('billing.noAmount') },
          {
            id: 'amount',
            header: t('billing.col.amount'),
            align: 'end',
            text: (row) => row.amount ?? '',
            cell: (row) => (row.amount ? <Money amount={row.amount} /> : t('billing.noAmount')),
          },
          {
            id: 'status',
            header: t('billing.col.status'),
            text: (row) => row.status,
            cell: (row) => <StatusBadge status={ITEM_BADGE[row.status]} />,
          },
          { id: 'note', header: t('billing.col.note'), text: (row) => row.note, cell: (row) => row.note || t('billing.noAmount'), sortable: false },
        ]}
        rows={rows}
        getRowKey={(row) => row.key}
        filename="billing-run.csv"
        emptyTitle={t('billing.empty')}
      />

      {dialog === 'override' ? (
        <ConfirmDialog
          title={t('billing.overrideTitle')}
          body={t('billing.overrideBody')}
          confirmLabel={t('billing.overrideConfirm')}
          tone="danger"
          onCancel={() => setDialog(null)}
          onConfirm={(reason) => {
            setDialog(null)
            onPost(reason)
          }}
        />
      ) : null}
      {dialog === 'cancel' ? (
        <ConfirmDialog
          title={t('billing.cancelTitle')}
          confirmLabel={t('billing.cancelConfirm')}
          tone="danger"
          onCancel={() => setDialog(null)}
          onConfirm={(reason) => {
            setDialog(null)
            onCancel(reason)
          }}
        />
      ) : null}
    </section>
  )
}

function Kpi({ label, value, money = false }: { label: string; value: string; money?: boolean }) {
  return (
    <div className="border-border rounded-md border p-3">
      <p className="text-title tabular-nums">{money ? <Money amount={value} /> : value}</p>
      <p className="text-caption text-muted">{label}</p>
    </div>
  )
}

export default function BillingRunPage() {
  const queryClient = useQueryClient()
  const [override, setOverride] = useState<BillingRun | null>(null)
  const [serverBlocked, setServerBlocked] = useState(false)
  const [now] = useState(() => new Date())
  const runs = useQuery({ queryKey: ['admin', 'billing-runs'], queryFn: listBillingRuns })
  const me = useQuery({ queryKey: ['admin', 'me'], queryFn: getAdminMe })
  const dashboard = useQuery({ queryKey: ['admin', 'dashboard'], queryFn: getAdminDashboard })
  const fetched = runs.data?.items[0] ?? null
  const run = preferRun(fetched, override)
  const items = useQuery({
    queryKey: ['admin', 'billing-runs', run?.id, 'items'],
    queryFn: () => listBillingRunItems(run!.id),
    enabled: Boolean(run),
  })
  const invoices = useQuery({
    queryKey: ['admin', 'invoices', run?.billing_period],
    queryFn: () => listInvoices(run!.billing_period),
    enabled: Boolean(run),
  })

  const mutation = useMutation({
    mutationFn: async (action: { type: string; reason?: string | null; period?: string }) => {
      if (action.type === 'create' && action.period) return createBillingRun(action.period)
      if (!run) throw new Error('missing run')
      if (action.type === 'calculate') return calculateBillingRun(run.id)
      if (action.type === 'approve') return approveBillingRun(run.id)
      if (action.type === 'post') return postBillingRun(run.id, action.reason ?? null)
      if (action.type === 'dispatch') return dispatchBillingRun(run.id)
      if (action.type === 'cancel' && action.reason) return cancelBillingRun(run.id, action.reason)
      throw new Error('unknown action')
    },
    onSuccess: (next) => {
      setServerBlocked(false)
      setOverride(next)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'billing-runs'] })
    },
    onError: (error) => {
      if (error instanceof Error && error.message === 'DUMP_GATE_BLOCKED') setServerBlocked(true)
    },
  })

  const phase = runs.isError ? 'error' : !runs.data ? 'loading' : runs.data.items.length === 0 && !override ? 'empty' : 'ready'

  return (
    <BillingRunView
      phase={phase}
      onRetry={() => void runs.refetch()}
      run={run}
      rows={previewRows(items.data?.items ?? [], invoices.data?.items ?? [])}
      meEmail={me.data?.email ?? ''}
      adminCount={1}
      verifiedDumpAt={dashboard.data?.last_heartbeat_at ?? null}
      now={now}
      busy={mutation.isPending}
      serverBlocked={serverBlocked}
      onCreate={(period) => mutation.mutate({ type: 'create', period })}
      onCalculate={() => mutation.mutate({ type: 'calculate' })}
      onRecalculate={() => mutation.mutate({ type: 'calculate' })}
      onApprove={() => mutation.mutate({ type: 'approve' })}
      onPost={(reason) => mutation.mutate({ type: 'post', reason })}
      onDispatch={() => mutation.mutate({ type: 'dispatch' })}
      onCancel={(reason) => mutation.mutate({ type: 'cancel', reason })}
    />
  )
}
