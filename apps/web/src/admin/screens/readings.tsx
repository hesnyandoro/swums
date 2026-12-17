import type { Reading } from '@swums/api-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useI18n } from '../../i18n'
import { Button, ConfirmDialog, DataTable, EmptyState, ErrorState, Skeleton, StatusBadge, type BadgeStatus } from '../../ui'
import { listReadings, reviewReading } from '../api'
import { formatNairobiDate, formatVolumeM3, showsConflict } from '../rules'
import type { AdminKey } from '../copy'
import { useAdminText } from '../text'

type ReviewAction = 'APPROVE' | 'REQUEST_REREAD'
type ReadingTab = 'all' | 'flagged' | 'rollover' | 'negative' | 'conflict'

const TABS: readonly { id: ReadingTab; label: AdminKey }[] = [
  { id: 'all', label: 'readings.tab.all' },
  { id: 'flagged', label: 'readings.tab.flagged' },
  { id: 'rollover', label: 'readings.tab.rollover' },
  { id: 'negative', label: 'readings.tab.negative' },
  { id: 'conflict', label: 'readings.tab.conflict' },
]

const FLAG_KEY: Record<string, AdminKey> = {
  ROLLOVER_SUSPECTED: 'readings.flag.ROLLOVER_SUSPECTED',
  NEGATIVE: 'readings.flag.NEGATIVE',
  HIGH_CONSUMPTION: 'readings.flag.HIGH_CONSUMPTION',
  NO_ACCESS: 'readings.flag.NO_ACCESS',
  METER_FAULTY: 'readings.flag.METER_FAULTY',
  DUPLICATE: 'readings.flag.DUPLICATE',
  CLOCK_SKEW: 'readings.flag.CLOCK_SKEW',
  GPS_DISTANCE: 'readings.flag.GPS_DISTANCE',
  PREVIOUS_MISMATCH: 'readings.flag.PREVIOUS_MISMATCH',
  PHOTO_PENDING: 'readings.flag.PHOTO_PENDING',
}

function statusBadge(reading: Reading): BadgeStatus | null {
  if (reading.status === 'PENDING' || reading.status === 'REREAD_REQUESTED' || reading.status === 'SUPERSEDED' || reading.status === 'APPROVED' || reading.status === 'REJECTED') {
    return reading.status
  }
  return null
}

function matchesTab(reading: Reading, tab: ReadingTab): boolean {
  if (tab === 'all') return true
  if (tab === 'rollover') return reading.exception_code === 'ROLLOVER_SUSPECTED'
  if (tab === 'negative') return reading.exception_code === 'NEGATIVE'
  if (tab === 'conflict') return showsConflict(reading)
  return reading.exception_code !== 'NONE' || reading.flags.length > 0
}

function canReview(status: Reading['status']): boolean {
  return status === 'PENDING' || status === 'REREAD_REQUESTED'
}

export interface ReadingsViewProps {
  phase: 'loading' | 'error' | 'empty' | 'ready'
  readings: readonly Reading[]
  onRetry?: () => void
  busy?: boolean
  onReview: (id: string, action: ReviewAction, reason: string) => void
}

export function ReadingsView({ phase, readings, onRetry, busy = false, onReview }: ReadingsViewProps) {
  const t = useAdminText()
  const { locale } = useI18n()
  const [tab, setTab] = useState<ReadingTab>('all')
  const [pending, setPending] = useState<{ id: string; action: ReviewAction } | null>(null)
  const visible = readings.filter((reading) => matchesTab(reading, tab))

  if (phase === 'loading') return <Skeleton lines={6} />
  if (phase === 'error') return <ErrorState onRetry={onRetry} />

  return (
    <section className="flex flex-col gap-4">
      <header>
        <h2 className="text-title">{t('readings.title')}</h2>
        <p className="text-muted mt-1 max-w-prose">{t('readings.lede')}</p>
      </header>
      {phase === 'empty' ? <EmptyState title={t('readings.empty')} /> : null}
      <div role="tablist" aria-label={t('readings.title')} className="flex gap-2 overflow-x-auto">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={
              tab === item.id
                ? 'border-primary text-primary min-h-tap border-b-2 px-3 font-medium'
                : 'text-muted min-h-tap px-3'
            }
            onClick={() => setTab(item.id)}
          >
            {t(item.label)}
          </button>
        ))}
      </div>
      <DataTable
        rows={visible}
        getRowKey={(row) => row.id}
        filename="readings.csv"
        emptyTitle={t('readings.empty')}
        filters={[
          {
            id: 'status',
            label: t('readings.statusFilter'),
            options: [
              { value: '', label: t('readings.all') },
              { value: 'PENDING', label: 'PENDING' },
              { value: 'REREAD_REQUESTED', label: 'REREAD_REQUESTED' },
              { value: 'SUPERSEDED', label: 'SUPERSEDED' },
              { value: 'CONFLICT', label: 'CONFLICT' },
            ],
            match: (row, value) => {
              if (!value) return true
              if (value === 'CONFLICT') return showsConflict(row)
              return row.status === value
            },
          },
        ]}
        columns={[
          {
            id: 'value',
            header: t('readings.col.value'),
            text: (row) => formatVolumeM3(row.reading_value) ?? row.reading_value,
            cell: (row) => <span className="tabular-nums">{formatVolumeM3(row.reading_value) ?? row.reading_value}</span>,
          },
          {
            id: 'usage',
            header: t('readings.col.usage'),
            text: (row) => formatVolumeM3(row.consumption_m3) ?? '',
            cell: (row) => <span className="tabular-nums">{formatVolumeM3(row.consumption_m3) ?? '—'}</span>,
          },
          {
            id: 'date',
            header: t('readings.col.date'),
            text: (row) => row.reading_date,
            cell: (row) => formatNairobiDate(row.reading_date, locale),
          },
          {
            id: 'flag',
            header: t('readings.col.flag'),
            sortable: false,
            text: (row) => flagText(row, t),
            cell: (row) => flagText(row, t) || '—',
          },
          {
            id: 'status',
            header: t('readings.col.status'),
            text: (row) => [statusBadge(row), showsConflict(row) ? 'CONFLICT' : ''].filter(Boolean).join(' '),
            cell: (row) => (
              <span className="flex flex-wrap gap-1">
                {statusBadge(row) ? <StatusBadge status={statusBadge(row) as BadgeStatus} /> : null}
                {showsConflict(row) ? <StatusBadge status="CONFLICT" /> : null}
              </span>
            ),
          },
          {
            id: 'action',
            header: t('readings.col.action'),
            sortable: false,
            text: () => '',
            cell: (row) =>
              canReview(row.status) ? (
                <span className="flex flex-wrap gap-2">
                  <Button onClick={() => setPending({ id: row.id, action: 'APPROVE' })} disabled={busy}>
                    {t('readings.approve')}
                  </Button>
                  <Button variant="secondary" onClick={() => setPending({ id: row.id, action: 'REQUEST_REREAD' })} disabled={busy}>
                    {t('readings.reread')}
                  </Button>
                </span>
              ) : (
                '—'
              ),
          },
        ]}
      />
      {pending ? (
        <ConfirmDialog
          title={pending.action === 'APPROVE' ? t('readings.approveTitle') : t('readings.rereadTitle')}
          confirmLabel={pending.action === 'APPROVE' ? t('readings.approve') : t('readings.reread')}
          onCancel={() => setPending(null)}
          onConfirm={(reason) => {
            const action = pending
            setPending(null)
            onReview(action.id, action.action, reason)
          }}
        />
      ) : null}
    </section>
  )
}

function flagText(reading: Reading, t: (key: AdminKey) => string): string {
  const codes = reading.exception_code === 'NONE' ? [] : [reading.exception_code]
  return [...codes, ...reading.flags]
    .map((code) => (FLAG_KEY[code] ? t(FLAG_KEY[code]) : code))
    .join(', ')
}

export default function ReadingsPage() {
  const queryClient = useQueryClient()
  const readings = useQuery({ queryKey: ['admin', 'readings'], queryFn: listReadings })
  const [overrides, setOverrides] = useState<Record<string, Reading['status']>>({})
  const review = useMutation({
    mutationFn: (input: { id: string; action: ReviewAction; reason: string }) =>
      reviewReading(input.id, input.action, input.reason),
    onSuccess: (_reading, input) => {
      setOverrides((current) => ({
        ...current,
        [input.id]: input.action === 'APPROVE' ? 'APPROVED' : 'REREAD_REQUESTED',
      }))
      void queryClient.invalidateQueries({ queryKey: ['admin', 'readings'] })
    },
  })
  const rows = (readings.data?.items ?? []).map((reading) =>
    overrides[reading.id] ? { ...reading, status: overrides[reading.id] } : reading,
  )
  const phase = readings.isError ? 'error' : !readings.data ? 'loading' : readings.data.items.length === 0 ? 'empty' : 'ready'

  return (
    <ReadingsView
      phase={phase}
      readings={rows}
      onRetry={() => void readings.refetch()}
      busy={review.isPending}
      onReview={(id, action, reason) => review.mutate({ id, action, reason })}
    />
  )
}
