import type { Notification } from '@swums/api-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useI18n } from '../../i18n'
import { Button, DataTable, DateTime, EmptyState, ErrorState, Select, Skeleton, StatusBadge, TextInput } from '../../ui'
import { createManualNotices, listNotifications, type ManualNoticeInput } from '../api'
import { isBillingPeriod, noticeBadge } from '../rules'
import type { AdminKey } from '../copy'
import { useAdminText } from '../text'

const KINDS = ['BILL', 'REMINDER_12', 'REMINDER_15'] as const
const KIND_KEY: Record<Notification['kind'], AdminKey> = {
  BILL: 'notify.kind.BILL',
  REMINDER_12: 'notify.kind.REMINDER_12',
  REMINDER_15: 'notify.kind.REMINDER_15',
  RECEIPT: 'notify.kind.RECEIPT',
  LATE_FEE_NOTICE: 'notify.kind.LATE_FEE_NOTICE',
  SIGNIN_OTP: 'notify.kind.SIGNIN_OTP',
  SIGNED_LINK: 'notify.kind.SIGNED_LINK',
}

export interface NotificationsViewProps {
  phase: 'loading' | 'error' | 'empty' | 'ready'
  notices: readonly Notification[]
  busy?: boolean
  onRetry?: () => void
  onExportCsv?: (csv: string, filename: string) => void
  onRecord: (input: ManualNoticeInput) => void
}

export function NotificationsView({ phase, notices, busy = false, onRetry, onExportCsv, onRecord }: NotificationsViewProps) {
  const t = useAdminText()
  const { locale } = useI18n()
  const accounts = [...new Set(notices.flatMap((notice) => (notice.account_id ? [notice.account_id] : [])))]
  const [selected, setSelected] = useState<string[]>([])
  const [kind, setKind] = useState<(typeof KINDS)[number]>('BILL')
  const [period, setPeriod] = useState('2026-12')
  const [note, setNote] = useState('')

  if (phase === 'loading') return <Skeleton lines={6} />
  if (phase === 'error') return <ErrorState onRetry={onRetry} />

  return (
    <section className="flex flex-col gap-6">
      <header>
        <h2 className="text-title">{t('notify.title')}</h2>
        <p className="text-muted mt-1 max-w-prose">{t('notify.lede')}</p>
      </header>
      {phase === 'empty' ? <EmptyState title={t('notify.empty')} /> : null}
      <DataTable
        rows={notices}
        getRowKey={(row) => row.id}
        filename={t('notify.csv')}
        onExportCsv={onExportCsv}
        emptyTitle={t('notify.empty')}
        filters={[
          {
            id: 'status',
            label: t('notify.statusFilter'),
            options: [
              { value: '', label: t('notify.all') },
              { value: 'PENDING', label: 'PENDING' },
              { value: 'SENDING', label: 'SENDING' },
              { value: 'SENT', label: 'SENT' },
              { value: 'DELIVERED', label: 'DELIVERED' },
              { value: 'FAILED', label: 'FAILED' },
            ],
            match: (row, value) => !value || noticeBadge(row) === value,
          },
          {
            id: 'kind',
            label: t('notify.kindFilter'),
            options: [
              { value: '', label: t('notify.all') },
              { value: 'BILL', label: t('notify.kind.BILL') },
              { value: 'RECEIPT', label: t('notify.kind.RECEIPT') },
              { value: 'REMINDER_12', label: t('notify.kind.REMINDER_12') },
            ],
            match: (row, value) => !value || row.kind === value,
          },
        ]}
        columns={[
          {
            id: 'sent',
            header: t('notify.col.sent'),
            text: (row) => row.created_at,
            sortValue: (row) => row.created_at,
            cell: (row) => <DateTime value={new Date(row.created_at)} />,
          },
          {
            id: 'account',
            header: t('notify.col.account'),
            text: (row) => row.account_id ?? '',
            cell: (row) => row.account_id ?? '—',
          },
          {
            id: 'kind',
            header: t('notify.col.kind'),
            text: (row) => t(KIND_KEY[row.kind]),
            cell: (row) => t(KIND_KEY[row.kind]),
          },
          {
            id: 'channel',
            header: t('notify.col.channel'),
            text: (row) => (row.channel === 'MANUAL' ? t('notify.channel.MANUAL') : t('notify.channel.SMS')),
            cell: (row) => (row.channel === 'MANUAL' ? t('notify.channel.MANUAL') : t('notify.channel.SMS')),
          },
          {
            id: 'status',
            header: t('notify.col.status'),
            text: (row) => noticeBadge(row),
            cell: (row) => <StatusBadge status={noticeBadge(row)} />,
          },
          {
            id: 'delivered',
            header: t('notify.col.delivered'),
            text: (row) => (row.delivered_at ? new Intl.DateTimeFormat(locale, { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(row.delivered_at)) : ''),
            cell: (row) => (row.delivered_at ? <DateTime value={new Date(row.delivered_at)} /> : '—'),
          },
        ]}
      />

      <form
        className="border-border flex max-w-xl flex-col gap-3 rounded-md border p-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (selected.length === 0 || !isBillingPeriod(period)) return
          onRecord({
            account_ids: selected,
            kind,
            period,
            ...(note.trim() ? { note: note.trim() } : {}),
          })
        }}
      >
        <h2 className="text-title">{t('notify.recordTitle')}</h2>
        <p className="text-muted">{t('notify.noBackdate')}</p>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-label">{t('notify.accounts')}</legend>
          {accounts.length === 0 ? <p className="text-muted">{t('notify.empty')}</p> : null}
          {accounts.map((accountId) => (
            <label key={accountId} className="flex min-h-tap items-center gap-2">
              <input
                type="checkbox"
                name="account_ids"
                value={accountId}
                checked={selected.includes(accountId)}
                onChange={(event) => {
                  setSelected((current) =>
                    event.target.checked ? [...current, accountId] : current.filter((id) => id !== accountId),
                  )
                }}
              />
              <span>{accountId}</span>
            </label>
          ))}
        </fieldset>
        <Select
          label={t('notify.kind')}
          name="kind"
          value={kind}
          onChange={(value) => {
            if (value === 'BILL' || value === 'REMINDER_12' || value === 'REMINDER_15') setKind(value)
          }}
          options={KINDS.map((value) => ({ value, label: t(`notify.kind.${value}`) }))}
        />
        <TextInput label={t('notify.period')} name="period" value={period} onChange={setPeriod} />
        <TextInput label={t('notify.note')} name="note" value={note} onChange={setNote} />
        <Button type="submit" disabled={selected.length === 0 || !isBillingPeriod(period) || busy} loading={busy}>
          {t('notify.record')}
        </Button>
      </form>
    </section>
  )
}

export default function NotificationsPage() {
  const queryClient = useQueryClient()
  const notices = useQuery({ queryKey: ['admin', 'notifications'], queryFn: listNotifications })
  const [extra, setExtra] = useState<Notification[]>([])
  const record = useMutation({
    mutationFn: createManualNotices,
    onSuccess: (result) => {
      setExtra((current) => [...result.notifications, ...current])
      void queryClient.invalidateQueries({ queryKey: ['admin', 'notifications'] })
    },
  })
  const rows = [...extra, ...(notices.data?.items ?? [])]
  const phase = notices.isError ? 'error' : !notices.data ? 'loading' : rows.length === 0 ? 'empty' : 'ready'

  return (
    <NotificationsView
      phase={phase}
      notices={rows}
      busy={record.isPending}
      onRetry={() => void notices.refetch()}
      onRecord={(input) => record.mutate(input)}
    />
  )
}
