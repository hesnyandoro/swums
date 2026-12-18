import type { Dashboard, LateFeeGate, LateFeeJobOutcome } from '@swums/api-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Alert, Button, ConfirmDialog, DataTable, DateTime, ErrorState, Skeleton } from '../../ui'
import { getAdminDashboard } from '../api'
import { staffErrorKey } from '../errors'
import { isOverdueReceipt } from '../rules'
import { useM3Text, type M3Key } from '../m3-copy'
import { forceLateFeeRun } from '../m3-api'

const GATE_KEY: Record<LateFeeGate, M3Key> = {
  QUEUE_BACKLOG: 'gate.QUEUE_BACKLOG',
  OPEN_DEAD_LETTERS: 'gate.OPEN_DEAD_LETTERS',
  UNDISMISSED_UNMATCHED: 'gate.UNDISMISSED_UNMATCHED',
  STATEMENT_NOT_COVERED: 'gate.STATEMENT_NOT_COVERED',
  RECONCILIATION_DIFFERENCE: 'gate.RECONCILIATION_DIFFERENCE',
}

const OUTCOME_KEY: Record<LateFeeJobOutcome, M3Key> = {
  APPLIED: 'dash.outcome.APPLIED',
  SKIPPED: 'dash.outcome.SKIPPED',
  FORCED: 'dash.outcome.FORCED',
}

export interface DashboardViewProps {
  phase: 'loading' | 'error' | 'ready'
  onRetry?: () => void
  dashboard: Dashboard | null
  outcome: LateFeeJobOutcome | null
  errorMessage: string | null
  busy?: boolean
  onRefresh: () => void
  onForce: (reason: string) => void
}

export function DashboardView({
  phase,
  onRetry,
  dashboard,
  outcome,
  errorMessage,
  busy = false,
  onRefresh,
  onForce,
}: DashboardViewProps) {
  const t = useM3Text()
  const [forceOpen, setForceOpen] = useState(false)
  const [reasonHint, setReasonHint] = useState<string | null>(null)
  if (phase === 'loading' || !dashboard) {
    if (phase === 'error') return <ErrorState onRetry={onRetry} />
    return <Skeleton lines={6} />
  }
  const block = dashboard.late_fee_block
  const receipts = dashboard.stale_receipts.filter((row) => isOverdueReceipt(row.age_hours))
  const shownOutcome = outcome ?? block.last_outcome

  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-title">{t('dash.title')}</h2>
          <p className="text-muted mt-1 max-w-prose">{t('dash.lede')}</p>
        </div>
        <Button variant="secondary" onClick={onRefresh} disabled={busy}>
          {t('dash.refresh')}
        </Button>
      </header>
      {errorMessage ? <Alert tone="error">{errorMessage}</Alert> : null}
      {reasonHint ? <Alert tone="warning">{reasonHint}</Alert> : null}
      {outcome ? (
        <Alert tone="success">
          {t('dash.outcome')}: {t(OUTCOME_KEY[outcome])}
        </Alert>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label={t('dash.openLetters')} value={String(dashboard.open_dead_letters)} href="/admin/dead-letters" />
        <Kpi label={t('dash.unmatched')} value={String(dashboard.undismissed_unmatched)} href="/admin/reconciliation" />
        <Kpi label={t('dash.backlog')} value={dashboard.queue_backlog === null ? '—' : String(dashboard.queue_backlog)} />
        <Kpi
          label={t('dash.heartbeat')}
          value={dashboard.last_heartbeat_at ? '' : '—'}
          time={dashboard.last_heartbeat_at}
        />
      </div>

      <section aria-label={t('dash.blockTitle')} className="border-border flex flex-col gap-3 rounded-md border p-4" data-testid="late-fee-block" data-blocked={block.blocked ? 'true' : 'false'}>
        <h3 className="text-title">{t('dash.blockTitle')}</h3>
        <p>{block.blocked ? t('dash.blocked') : t('dash.clear')}</p>
        {block.gates.length > 0 ? (
          <ul className="list-disc ps-5">
            {block.gates.map((gate) => (
              <li key={gate}>{t(GATE_KEY[gate])}</li>
            ))}
          </ul>
        ) : null}
        <p className="text-muted">
          {t('dash.lastRun')}: {block.last_run_at ? <DateTime value={new Date(block.last_run_at)} /> : '—'}
          {shownOutcome ? ` · ${t('dash.outcome')}: ${t(OUTCOME_KEY[shownOutcome])}` : ''}
        </p>
        {block.force_run_available ? (
          <Button variant="danger" onClick={() => setForceOpen(true)} disabled={busy}>
            {t('dash.force')}
          </Button>
        ) : (
          <p>{t('dash.forceOwner')}</p>
        )}
      </section>

      <section aria-label={t('dash.receipts')} className="flex flex-col gap-3">
        <h3 className="text-title">{t('dash.receipts')}</h3>
        {receipts.length === 0 ? <p role="status">{t('dash.receiptsEmpty')}</p> : (
        <DataTable
          rows={receipts}
          getRowKey={(row) => row.notification_id}
          filename="stale-receipts.csv"
          emptyTitle={t('dash.receiptsEmpty')}
          columns={[
            {
              id: 'account',
              header: t('dash.col.account'),
              text: (row) => row.account_number,
              cell: (row) => <span data-testid="stale-receipt">{row.account_number}</span>,
            },
            {
              id: 'age',
              header: t('dash.col.age'),
              text: (row) => String(row.age_hours),
              sortValue: (row) => row.age_hours,
              cell: (row) => <span className="tabular-nums">{row.age_hours}</span>,
            },
            {
              id: 'since',
              header: t('dash.col.since'),
              text: (row) => row.created_at,
              cell: (row) => <DateTime value={new Date(row.created_at)} />,
            },
          ]}
        />
        )}
      </section>

      {forceOpen ? (
        <ConfirmDialog
          title={t('dash.forceTitle')}
          body={t('dash.forceBody')}
          confirmLabel={t('dash.forceConfirm')}
          tone="danger"
          onCancel={() => setForceOpen(false)}
          onConfirm={(reason) => {
            if (reason.trim().length < 3) {
              setForceOpen(false)
              setReasonHint(t('action.reasonShort'))
              return
            }
            setReasonHint(null)
            setForceOpen(false)
            onForce(reason.trim())
          }}
        />
      ) : null}
    </section>
  )
}

function Kpi({ label, value, href, time }: { label: string; value: string; href?: string; time?: string | null }) {
  const body = (
    <>
      <p className="text-title tabular-nums">{time ? <DateTime value={new Date(time)} /> : value}</p>
      <p className="text-caption text-muted">{label}</p>
    </>
  )
  if (!href) {
    return <div className="border-border rounded-md border p-3">{body}</div>
  }
  return (
    <a href={href} className="border-border hover:bg-surface-alt block min-h-tap rounded-md border p-3">
      {body}
    </a>
  )
}

export default function DashboardPage() {
  const t = useM3Text()
  const queryClient = useQueryClient()
  const dashboard = useQuery({ queryKey: ['admin', 'dashboard'], queryFn: getAdminDashboard })
  const [outcome, setOutcome] = useState<LateFeeJobOutcome | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const force = useMutation({
    mutationFn: (reason: string) => forceLateFeeRun(reason),
    onSuccess: (run) => {
      setOutcome(run.outcome)
      setErrorMessage(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'dashboard'] })
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const phase = dashboard.isError ? 'error' : !dashboard.data ? 'loading' : 'ready'

  return (
    <DashboardView
      phase={phase}
      onRetry={() => void dashboard.refetch()}
      dashboard={dashboard.data ?? null}
      outcome={outcome}
      errorMessage={errorMessage}
      busy={force.isPending}
      onRefresh={() => void dashboard.refetch()}
      onForce={(reason) => force.mutate(reason)}
    />
  )
}
