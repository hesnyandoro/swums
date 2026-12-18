import type { Approval } from '@swums/api-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Alert, Button, ConfirmDialog, DataTable, DateTime, EmptyState, ErrorState, Select, Skeleton } from '../../ui'
import { getAdminMe } from '../api'
import { useM3Text, type M3Key } from '../m3-copy'
import { isSameApprover, staffErrorKey } from '../errors'
import { canApproveRequest } from '../rules'
import { StaffBadge } from '../badge'
import { decideApproval, listApprovals } from '../m3-api'

const KIND_KEY: Record<Approval['kind'], M3Key> = {
  CREDIT_NOTE: 'approvals.kind.CREDIT_NOTE',
  DEBIT_NOTE: 'approvals.kind.DEBIT_NOTE',
  PAYMENT_CORRECTION: 'approvals.kind.PAYMENT_CORRECTION',
  TARIFF_PUBLISH: 'approvals.kind.TARIFF_PUBLISH',
  BILLING_RUN: 'approvals.kind.BILLING_RUN',
}

type InboxStatus = Approval['status']

export interface ApprovalsViewProps {
  phase: 'loading' | 'error' | 'ready'
  onRetry?: () => void
  approvals: readonly Approval[]
  status: InboxStatus
  meEmail: string
  adminCount: number
  blockedIds: readonly string[]
  errorMessage: string | null
  busy?: boolean
  onStatus: (status: InboxStatus) => void
  onDecide: (id: string, decision: 'APPROVE' | 'REJECT', reason: string) => void
}

export function ApprovalsView({
  phase,
  onRetry,
  approvals,
  status,
  meEmail,
  adminCount,
  blockedIds,
  errorMessage,
  busy = false,
  onStatus,
  onDecide,
}: ApprovalsViewProps) {
  const t = useM3Text()
  const [pending, setPending] = useState<{ id: string; decision: 'APPROVE' | 'REJECT' } | null>(null)
  const [reasonHint, setReasonHint] = useState<string | null>(null)
  if (phase === 'loading') return <Skeleton lines={6} />
  if (phase === 'error') return <ErrorState onRetry={onRetry} />

  return (
    <section className="flex flex-col gap-4">
      <header>
        <h2 className="text-title">{t('approvals.title')}</h2>
        <p className="text-muted mt-1 max-w-prose">{t('approvals.lede')}</p>
      </header>
      {errorMessage ? <Alert tone="error">{errorMessage}</Alert> : null}
      {reasonHint ? <Alert tone="warning">{reasonHint}</Alert> : null}
      <div className="max-w-xs">
        <Select
          label={t('approvals.filter')}
          value={status}
          onChange={(next) => {
            if (next === 'PENDING' || next === 'APPROVED' || next === 'REJECTED') onStatus(next)
          }}
          options={[
            { value: 'PENDING', label: t('approvals.pending') },
            { value: 'APPROVED', label: t('approvals.approved') },
            { value: 'REJECTED', label: t('approvals.rejected') },
          ]}
        />
      </div>
      {approvals.length === 0 ? <EmptyState title={t('approvals.empty')} /> : (
        <DataTable
          rows={approvals}
          getRowKey={(row) => row.id}
          filename="approvals.csv"
          emptyTitle={t('approvals.empty')}
          columns={[
            {
              id: 'kind',
              header: t('approvals.col.kind'),
              text: (row) => t(KIND_KEY[row.kind]),
              cell: (row) => t(KIND_KEY[row.kind]),
            },
            { id: 'summary', header: t('approvals.col.summary'), text: (row) => row.summary, cell: (row) => row.summary },
            { id: 'by', header: t('approvals.col.by'), text: (row) => row.requested_by, cell: (row) => row.requested_by },
            {
              id: 'when',
              header: t('dash.col.since'),
              text: (row) => row.requested_at,
              cell: (row) => <DateTime value={new Date(row.requested_at)} />,
            },
            {
              id: 'status',
              header: t('approvals.col.status'),
              text: (row) => row.status,
              cell: (row) => <StaffBadge status={row.status} />,
            },
            {
              id: 'action',
              header: t('approvals.approve'),
              sortable: false,
              text: () => '',
              cell: (row) => {
                if (row.status !== 'PENDING') return '—'
                const allowed = canApproveRequest({
                  adminCount,
                  requestedBy: row.requested_by,
                  currentEmail: meEmail,
                }) && !blockedIds.includes(row.id)
                return (
                  <span className="flex flex-wrap gap-2">
                    <Button onClick={() => setPending({ id: row.id, decision: 'APPROVE' })} disabled={busy || !allowed}>
                      {t('approvals.approve')}
                    </Button>
                    <Button variant="secondary" onClick={() => setPending({ id: row.id, decision: 'REJECT' })} disabled={busy}>
                      {t('approvals.reject')}
                    </Button>
                    {!allowed ? <span data-testid="approval-mode">{t('approvals.blocked')}</span> : null}
                  </span>
                )
              },
            },
          ]}
        />
      )}
      {pending ? (
        <ConfirmDialog
          title={pending.decision === 'APPROVE' ? t('approvals.approveTitle') : t('approvals.rejectTitle')}
          confirmLabel={pending.decision === 'APPROVE' ? t('approvals.approve') : t('approvals.reject')}
          tone={pending.decision === 'REJECT' ? 'danger' : 'default'}
          onCancel={() => setPending(null)}
          onConfirm={(reason) => {
            if (reason.trim().length < 3) {
              setPending(null)
              setReasonHint(t('action.reasonShort'))
              return
            }
            const action = pending
            setReasonHint(null)
            setPending(null)
            onDecide(action.id, action.decision, reason.trim())
          }}
        />
      ) : null}
    </section>
  )
}

export default function ApprovalsPage() {
  const t = useM3Text()
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<InboxStatus>('PENDING')
  const [overrides, setOverrides] = useState<Record<string, Approval['status']>>({})
  const [blockedIds, setBlockedIds] = useState<string[]>([])
  const [adminCount, setAdminCount] = useState(1)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const inbox = useQuery({ queryKey: ['admin', 'approvals', status], queryFn: () => listApprovals(status) })
  const me = useQuery({ queryKey: ['admin', 'me'], queryFn: getAdminMe })
  const decide = useMutation({
    mutationFn: (input: { id: string; decision: 'APPROVE' | 'REJECT'; reason: string }) =>
      decideApproval(input.id, { decision: input.decision, reason: input.reason }),
    onSuccess: (approval) => {
      setOverrides((current) => ({ ...current, [approval.id]: approval.status }))
      setErrorMessage(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'approvals'] })
    },
    onError: (error, input) => {
      setErrorMessage(t(staffErrorKey(error)))
      if (isSameApprover(error)) {
        setAdminCount(2)
        setBlockedIds((current) => (current.includes(input.id) ? current : [...current, input.id]))
      }
    },
  })
  const rows = (inbox.data?.items ?? []).map((item) =>
    overrides[item.id] ? { ...item, status: overrides[item.id]! } : item,
  )
  const phase = inbox.isError ? 'error' : !inbox.data ? 'loading' : 'ready'

  return (
    <ApprovalsView
      phase={phase}
      onRetry={() => void inbox.refetch()}
      approvals={rows}
      status={status}
      meEmail={me.data?.email ?? ''}
      adminCount={adminCount}
      blockedIds={blockedIds}
      errorMessage={errorMessage}
      busy={decide.isPending}
      onStatus={setStatus}
      onDecide={(id, decision, reason) => decide.mutate({ id, decision, reason })}
    />
  )
}
