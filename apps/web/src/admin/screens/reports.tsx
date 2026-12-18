import type { ReportId } from '@swums/api-contract'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { formatMoney, type Locale, useI18n } from '../../i18n'
import { HttpError } from '../../query'
import {
  Alert,
  Button,
  DataTable,
  DateTime,
  ErrorState,
  Money,
  Select,
  StatusBadge,
  TextInput,
  type BadgeStatus,
  type DataColumn,
} from '../../ui'
import { cx } from '../../ui/cx'
import { Icon, type IconName } from '../../ui/icons'
import { getAdminMe } from '../api'
import type { AdminKey } from '../copy'
import { downloadReportCsv, getReport } from '../reports-api'
import { reportsCopy, type ReportsKey } from '../reports-copy'
import { formatNairobiDate, formatVolumeM3 } from '../rules'
import {
  PAYMENT_CHANNELS,
  REPORT_IDS,
  TARIFF_CATEGORIES,
  dataRows,
  displayPhone,
  filterProblems,
  filtersFromSearch,
  isDisconnectionReason,
  isReportId,
  isStale,
  queryFromFilters,
  searchFromFilters,
  summaryFor,
  usesChannel,
  usesDateRange,
  usesPeriod,
  type DisconnectionReasonCode,
  type FilterProblems,
  type ReportFilters,
  type ReportRequestQuery,
  type ReportRow,
  type SummaryLabel,
  type SummarySpec,
} from '../report-query'
import { useAdminText } from '../text'

const PAGE_SIZE = 25

const SUMMARY_KEY: Record<SummaryLabel, ReportsKey> = {
  count: 'reports.summary.count',
  collected: 'reports.summary.collected',
  balance: 'reports.summary.balance',
  current: 'reports.summary.current',
  days_1_30: 'reports.summary.days_1_30',
  days_31_60: 'reports.summary.days_31_60',
  days_61_90: 'reports.summary.days_61_90',
  days_90_plus: 'reports.summary.days_90_plus',
  eligible: 'reports.summary.eligible',
  rows: 'reports.summary.rows',
  stale: 'reports.summary.stale',
  consumption: 'reports.summary.consumption',
  billedWater: 'reports.summary.billedWater',
  billed: 'reports.summary.billed',
  rate: 'reports.summary.rate',
  arrears: 'reports.summary.arrears',
}

const REASON_KEY: Record<DisconnectionReasonCode, ReportsKey> = {
  ELIGIBLE: 'reports.reason.ELIGIBLE',
  NO_DELIVERY_PROOF_BY_12TH: 'reports.reason.NO_DELIVERY_PROOF_BY_12TH',
  BALANCE_CLEARED: 'reports.reason.BALANCE_CLEARED',
  ACCOUNT_CLOSED: 'reports.reason.ACCOUNT_CLOSED',
  DISPUTED_OR_WAIVED: 'reports.reason.DISPUTED_OR_WAIVED',
  NOT_YET_ELIGIBLE: 'reports.reason.NOT_YET_ELIGIBLE',
  NOT_LATE_AT_DUE: 'reports.reason.NOT_LATE_AT_DUE',
}

const READING_FLAG: Record<string, AdminKey> = {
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

const TARIFF_KEY: Record<(typeof TARIFF_CATEGORIES)[number], ReportsKey> = {
  DOMESTIC: 'reports.tariff.DOMESTIC',
  MULTI_DWELLING: 'reports.tariff.MULTI_DWELLING',
  COMMERCIAL: 'reports.tariff.COMMERCIAL',
  INSTITUTION: 'reports.tariff.INSTITUTION',
}

type TableRow = ReportRow & { id: string }
type Phase = 'loading' | 'ready' | 'empty' | 'error' | 'forbidden' | 'unauthorized'
type Translator = (key: ReportsKey | AdminKey) => string

function useReportText(): Translator {
  const admin = useAdminText()
  const { locale } = useI18n()
  return (key) => (key in reportsCopy['en-KE'] ? reportsCopy[locale][key as ReportsKey] : admin(key as AdminKey))
}

export interface ReportsViewProps {
  report: ReportId
  filters: ReportFilters
  phase: Phase
  rows: readonly ReportRow[]
  generatedAt?: string | null
  onRetry?: () => void
  onReport: (report: ReportId) => void
  onApply: (filters: ReportFilters) => void
  onDownload: () => void
  downloading?: boolean
  csvMessage?: string
  csvAlert?: boolean
  pageSize?: number
}

function problemMessage(problem: 'date' | 'range' | 'period' | 'account' | 'meter' | undefined, t: Translator): string | undefined {
  if (problem === 'date') return t('reports.error.date')
  if (problem === 'range') return t('reports.error.range')
  if (problem === 'period') return t('reports.error.period')
  if (problem === 'account') return t('reports.error.account')
  if (problem === 'meter') return t('reports.error.meter')
  return undefined
}

function moveTab(event: KeyboardEvent<HTMLDivElement>, ids: readonly string[], current: string, select: (id: string) => void) {
  const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
  if (!delta) return
  event.preventDefault()
  const index = ids.indexOf(current)
  const next = ids[(index + delta + ids.length) % ids.length] ?? ids[0]
  if (!next) return
  select(next)
  event.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus()
}

function Indicator({ tone, icon, label }: { tone: 'paid' | 'pending' | 'overdue'; icon: IconName; label: string }) {
  const toneClass =
    tone === 'paid' ? 'bg-paid-bg text-paid-fg' : tone === 'overdue' ? 'bg-overdue-bg text-overdue-fg' : 'bg-pending-bg text-pending-fg'
  return (
    <span className={cx('text-label inline-flex items-center gap-1 rounded-sm px-2 py-0.5 font-medium whitespace-normal', toneClass)}>
      <Icon name={icon} />
      <span>{label}</span>
    </span>
  )
}

function reasonTone(reason: DisconnectionReasonCode): 'paid' | 'pending' | 'overdue' {
  if (reason === 'ELIGIBLE') return 'paid'
  if (reason === 'ACCOUNT_CLOSED' || reason === 'DISPUTED_OR_WAIVED') return 'overdue'
  return 'pending'
}

function MoneyCell({ value }: { value: string | null | undefined }) {
  if (!value) return <>—</>
  const negative = value.startsWith('-')
  const body = negative ? value.slice(1) : value
  if (!/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(body)) return <>{value}</>
  const digits = value.includes('.') ? 2 : 0
  return <Money amount={value} fractionDigits={digits} />
}

function VolumeCell({ value }: { value: string | null | undefined }) {
  if (!value) return <>—</>
  const formatted = formatVolumeM3(value)
  return <span className="tabular-nums">{formatted ?? value}</span>
}

function summaryText(item: SummarySpec, locale: Locale): string {
  if (item.kind === 'money0') return formatMoney(item.value, locale, 0)
  if (item.kind === 'money2') return formatMoney(item.value, locale, 2)
  if (item.kind === 'volume') return `${formatVolumeM3(item.value) ?? item.value} m³`
  if (item.kind === 'percent') return item.value ? `${item.value}%` : '—'
  return item.value
}

function cellText(value: string | null | undefined): string {
  return value ?? ''
}

function withIds(rows: readonly ReportRow[]): TableRow[] {
  return rows.map((row, index) => ({
    ...row,
    id: [
      index,
      row.account_number,
      row.receipt_number,
      row.day,
      row.period,
      row.billing_period,
      row.meter_serial,
      row.channel,
    ]
      .filter((part) => part !== null && part !== undefined && part !== '')
      .join(':'),
  }))
}

export function ReportsView({
  report,
  filters,
  phase,
  rows,
  generatedAt = null,
  onRetry,
  onReport,
  onApply,
  onDownload,
  downloading = false,
  csvMessage = '',
  csvAlert = false,
  pageSize = PAGE_SIZE,
}: ReportsViewProps) {
  const t = useReportText()
  const { locale } = useI18n()
  const applied = JSON.stringify(filters)
  const [seen, setSeen] = useState(applied)
  const [draft, setDraft] = useState(filters)
  const [problems, setProblems] = useState<FilterProblems>({})
  if (seen !== applied) {
    setSeen(applied)
    setDraft(filters)
    setProblems({})
  }

  const generated = generatedAt ? new Date(generatedAt) : null
  const generatedOk = generated && !Number.isNaN(generated.getTime()) ? generated : null
  const tableRows = withIds(dataRows(report, rows))
  const summary = phase === 'ready' || phase === 'empty' ? summaryFor(report, rows) : []
  const showTable = phase === 'loading' || phase === 'ready' || phase === 'empty'

  function setField<K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) {
    setDraft((current) => ({ ...current, [key]: value }))
    setProblems((current) => ({ ...current, [key]: undefined }))
  }

  function apply(event: FormEvent) {
    event.preventDefault()
    const next = filterProblems(report, draft)
    setProblems(next)
    if (Object.keys(next).length > 0) return
    onApply(draft)
  }

  const columns = columnsFor(report, t, locale)

  return (
    <section className="flex flex-col gap-4">
      <header>
        <h2 className="text-title">{t(`reports.id.${report}`)}</h2>
        <p className="text-muted mt-1 max-w-prose">{t(`reports.lede.${report}`)}</p>
        {generatedOk ? (
          <p className="text-caption text-muted mt-1">
            {t('reports.generated')} <DateTime value={generatedOk} />
          </p>
        ) : null}
      </header>
      <div
        role="tablist"
        aria-label={t('reports.switch')}
        className="flex gap-2 overflow-x-auto"
        onKeyDown={(event) => moveTab(event, REPORT_IDS, report, (id) => onReport(id as ReportId))}
      >
        {REPORT_IDS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`report-tab-${id}`}
            data-tab={id}
            aria-selected={report === id}
            aria-controls="report-panel"
            tabIndex={report === id ? 0 : -1}
            className={
              report === id
                ? 'border-primary text-primary min-h-tap shrink-0 border-b-2 px-3 font-medium'
                : 'text-muted min-h-tap shrink-0 px-3'
            }
            onClick={() => onReport(id)}
          >
            {t(`reports.id.${id}`)}
          </button>
        ))}
      </div>
      <div id="report-panel" role="tabpanel" aria-labelledby={`report-tab-${report}`} aria-busy={phase === 'loading' || undefined} className="flex flex-col gap-4">
        {report === 'aged-debtors' ? (
          <div
            role="tablist"
            aria-label={t('reports.tab.disconnection')}
            className="flex gap-2 overflow-x-auto"
            onKeyDown={(event) => moveTab(event, ['all', 'disconnection'], filters.tab, (id) => onApply({ ...filters, tab: id as ReportFilters['tab'] }))}
          >
            {(['all', 'disconnection'] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                data-tab={id}
                aria-selected={filters.tab === id}
                tabIndex={filters.tab === id ? 0 : -1}
                className={
                  filters.tab === id
                    ? 'border-primary text-primary min-h-tap shrink-0 border-b-2 px-3 font-medium'
                    : 'text-muted min-h-tap shrink-0 px-3'
                }
                onClick={() => onApply({ ...filters, tab: id })}
              >
                {t(id === 'all' ? 'reports.tab.all' : 'reports.tab.disconnection')}
              </button>
            ))}
          </div>
        ) : null}
        {report === 'aged-debtors' && filters.tab === 'disconnection' ? (
          <p className="text-muted max-w-prose">{t('reports.disconnectionNote')}</p>
        ) : null}
        <form aria-label={t('reports.filters')} className="grid gap-3 md:grid-cols-2 xl:grid-cols-4" onSubmit={apply}>
          {usesDateRange(report) ? (
            <>
              <TextInput
                label={t('reports.from')}
                name="from"
                value={draft.from}
                helper={t('reports.dateHelp')}
                error={problemMessage(problems.from, t)}
                onChange={(value) => setField('from', value)}
              />
              <TextInput
                label={t('reports.to')}
                name="to"
                value={draft.to}
                helper={t('reports.dateHelp')}
                error={problemMessage(problems.to, t)}
                onChange={(value) => setField('to', value)}
              />
            </>
          ) : null}
          {usesChannel(report) ? (
            <Select
              label={t('reports.channel')}
              name="method"
              value={draft.method}
              onChange={(value) => setField('method', value)}
              options={[
                { value: '', label: t('reports.channel.all') },
                ...PAYMENT_CHANNELS.map((channel) => ({ value: channel, label: channel })),
              ]}
            />
          ) : null}
          {report === 'unmatched-payments' ? (
            <Select
              label={t('reports.status')}
              name="status"
              value={draft.status}
              onChange={(value) => setField('status', value)}
              options={[
                { value: '', label: t('reports.status.all') },
                { value: 'UNMATCHED', label: t('reports.status.UNMATCHED') },
              ]}
            />
          ) : null}
          {usesPeriod(report) ? (
            <>
              <TextInput
                label={t('reports.period')}
                name="period"
                value={draft.period}
                helper={t('reports.periodHelp')}
                error={problemMessage(problems.period, t)}
                onChange={(value) => setField('period', value)}
              />
              <TextInput
                label={t('reports.fromPeriod')}
                name="from_period"
                value={draft.from_period}
                error={problemMessage(problems.from_period, t)}
                onChange={(value) => setField('from_period', value)}
              />
              <TextInput
                label={t('reports.toPeriod')}
                name="to_period"
                value={draft.to_period}
                error={problemMessage(problems.to_period, t)}
                onChange={(value) => setField('to_period', value)}
              />
            </>
          ) : null}
          {report === 'consumption-by-meter' ? (
            <>
              <TextInput
                label={t('reports.account')}
                name="account_number"
                value={draft.account_number}
                error={problemMessage(problems.account_number, t)}
                onChange={(value) => setField('account_number', value)}
              />
              <TextInput
                label={t('reports.meter')}
                name="meter_serial"
                value={draft.meter_serial}
                error={problemMessage(problems.meter_serial, t)}
                onChange={(value) => setField('meter_serial', value)}
              />
              <Select
                label={t('reports.tariff')}
                name="customer_category"
                value={draft.customer_category}
                onChange={(value) => setField('customer_category', value)}
                options={[
                  { value: '', label: t('reports.tariff.all') },
                  ...TARIFF_CATEGORIES.map((category) => ({ value: category, label: t(TARIFF_KEY[category]) })),
                ]}
              />
            </>
          ) : null}
          <div className="flex items-end">
            <Button type="submit">{t('reports.apply')}</Button>
          </div>
        </form>
        {phase === 'forbidden' ? <Alert tone="error">{t('reports.forbidden')}</Alert> : null}
        {phase === 'unauthorized' ? <Alert tone="error">{t('reports.unauthorized')}</Alert> : null}
        {phase === 'error' ? <ErrorState onRetry={onRetry} /> : null}
        {summary.length > 0 ? (
          <div role="region" aria-label={t('reports.summary')} className="bg-surface-alt grid gap-3 rounded-md p-3 sm:grid-cols-2 lg:grid-cols-4">
            {summary.map((item) => (
              <div key={item.id}>
                <p className="text-caption text-muted">{t(SUMMARY_KEY[item.label])}</p>
                <p className="text-title tabular-nums">{summaryText(item, locale)}</p>
              </div>
            ))}
          </div>
        ) : null}
        {showTable ? (
          <DataTable
            rows={tableRows}
            loading={phase === 'loading'}
            pageSize={pageSize}
            filename={`${report}.csv`}
            getRowKey={(row) => row.id}
            emptyTitle={t('reports.empty')}
            onDownloadRequest={onDownload}
            downloading={downloading}
            rowClassName={(row) => (report === 'unmatched-payments' && isStale(row) ? 'bg-pending-bg' : undefined)}
            columns={columns}
          />
        ) : null}
      </div>
      <div aria-atomic="true" aria-live={csvAlert ? 'assertive' : 'polite'} role={csvAlert ? 'alert' : undefined}>
        {csvMessage}
      </div>
    </section>
  )
}

function columnsFor(report: ReportId, t: Translator, locale: Locale): DataColumn<TableRow>[] {
  const header = (key: ReportsKey) => t(key)
  if (report === 'collections-by-day') {
    return [
      textColumn('day', header('reports.col.day'), (row) => (row.day ? formatNairobiDate(row.day, locale) : '')),
      textColumn('channel', header('reports.col.channel'), (row) => cellText(row.channel)),
      textColumn('payment_count', header('reports.col.payment_count'), (row) => cellText(row.payment_count), 'end'),
      moneyColumn('total_kes', header('reports.col.total_kes')),
    ]
  }
  if (report === 'aged-debtors') {
    return [
      textColumn('account_number', header('reports.col.account_number'), (row) => cellText(row.account_number)),
      textColumn('customer_name', header('reports.col.customer_name'), (row) => cellText(row.customer_name)),
      textColumn('account_status', header('reports.col.account_status'), (row) => cellText(row.account_status)),
      moneyColumn('balance_kes', header('reports.col.balance_kes')),
      moneyColumn('current_kes', header('reports.col.current_kes')),
      moneyColumn('days_1_30_kes', header('reports.col.days_1_30_kes')),
      moneyColumn('days_31_60_kes', header('reports.col.days_31_60_kes')),
      moneyColumn('days_61_90_kes', header('reports.col.days_61_90_kes')),
      moneyColumn('days_90_plus_kes', header('reports.col.days_90_plus_kes')),
      {
        id: 'disconnection_eligible',
        header: header('reports.col.disconnection_eligible'),
        text: (row) => (row.disconnection_eligible === 'true' ? t('reports.yes') : t('reports.no')),
        cell: (row) => (row.disconnection_eligible === 'true' ? t('reports.yes') : t('reports.no')),
      },
      {
        id: 'disconnection_reason',
        header: header('reports.col.disconnection_reason'),
        sortable: false,
        text: (row) => reasonLabel(row, t),
        cell: (row) => <ReasonBadge row={row} t={t} />,
      },
      textColumn('oldest_due_date', header('reports.col.oldest_due_date'), (row) =>
        row.oldest_due_date ? formatNairobiDate(row.oldest_due_date, locale) : '',
      ),
    ]
  }
  if (report === 'unmatched-payments') {
    return [
      textColumn('receipt_number', header('reports.col.receipt_number'), (row) => cellText(row.receipt_number)),
      moneyColumn('amount_kes', header('reports.col.amount_kes')),
      textColumn('account_ref', header('reports.col.account_ref'), (row) => cellText(row.account_ref)),
      {
        id: 'payer_phone',
        header: header('reports.col.payer_phone'),
        text: (row) => displayPhone(row.payer_phone),
        cell: (row) => displayPhone(row.payer_phone) || '—',
      },
      {
        id: 'status',
        header: header('reports.col.status'),
        text: (row) => cellText(row.status),
        cell: (row) => <PaymentStatus value={row.status} />,
      },
      {
        id: 'review_reason',
        header: header('reports.col.review_reason'),
        text: (row) => (row.review_reason === 'INTENT_MISMATCH' ? t('reports.review.INTENT_MISMATCH') : cellText(row.review_reason)),
        cell: (row) =>
          row.review_reason === 'INTENT_MISMATCH' ? (
            <Indicator tone="pending" icon="alert" label={t('reports.review.INTENT_MISMATCH')} />
          ) : (
            cellText(row.review_reason) || '—'
          ),
      },
      textColumn('method', header('reports.col.method'), (row) => cellText(row.method)),
      {
        id: 'paid_at',
        header: header('reports.col.paid_at'),
        text: (row) => cellText(row.paid_at),
        cell: (row) => <Stamp value={row.paid_at} />,
      },
      {
        id: 'age_hours',
        header: header('reports.col.age_hours'),
        align: 'end',
        sortValue: (row) => Number(row.age_hours ?? 0),
        text: (row) => cellText(row.age_hours),
        cell: (row) => <span className="tabular-nums">{row.age_hours ?? '—'}</span>,
      },
      {
        id: 'stale_over_48h',
        header: header('reports.col.stale_over_48h'),
        sortable: false,
        text: (row) => (isStale(row) ? t('reports.stale') : ''),
        cell: (row) => (isStale(row) ? <Indicator tone="pending" icon="alert" label={t('reports.stale')} /> : '—'),
      },
    ]
  }
  if (report === 'consumption-by-meter') {
    return [
      textColumn('meter_serial', header('reports.col.meter_serial'), (row) => cellText(row.meter_serial)),
      textColumn('account_number', header('reports.col.account_number'), (row) => cellText(row.account_number)),
      textColumn('billing_period', header('reports.col.billing_period'), (row) => cellText(row.billing_period)),
      {
        id: 'customer_category',
        header: header('reports.col.customer_category'),
        text: (row) => tariffLabel(row.customer_category, t),
        cell: (row) => tariffLabel(row.customer_category, t) || '—',
      },
      volumeColumn('previous_reading', header('reports.col.previous_reading')),
      volumeColumn('current_reading', header('reports.col.current_reading')),
      volumeColumn('consumption_m3', header('reports.col.consumption_m3')),
      moneyColumn('billed_water_kes', header('reports.col.billed_water_kes')),
      {
        id: 'exception_flags',
        header: header('reports.col.exception_flags'),
        sortable: false,
        text: (row) => flagLabels(row.exception_flags, t).join(', '),
        cell: (row) => <FlagList value={row.exception_flags} t={t} />,
      },
    ]
  }
  return [
    textColumn('period', header('reports.col.period'), (row) => cellText(row.period)),
    moneyColumn('billed_kes', header('reports.col.billed_kes')),
    moneyColumn('collected_kes', header('reports.col.collected_kes')),
    {
      id: 'collection_rate_pct',
      header: header('reports.col.collection_rate_pct'),
      align: 'end',
      sortValue: (row) => Number(row.collection_rate_pct ?? 0),
      text: (row) => (row.collection_rate_pct ? `${row.collection_rate_pct}%` : ''),
      cell: (row) => <span className="tabular-nums">{row.collection_rate_pct ? `${row.collection_rate_pct}%` : '—'}</span>,
    },
    moneyColumn('arrears_delta_kes', header('reports.col.arrears_delta_kes')),
  ]
}

function textColumn(
  id: string,
  header: string,
  text: (row: TableRow) => string,
  align?: 'end',
): DataColumn<TableRow> {
  return {
    id,
    header,
    align,
    text,
    cell: (row) => text(row) || '—',
  }
}

function moneyColumn(id: keyof ReportRow, header: string): DataColumn<TableRow> {
  return {
    id,
    header,
    align: 'end',
    sortValue: (row) => Number(row[id] ?? 0),
    text: (row) => cellText(row[id]),
    cell: (row) => <MoneyCell value={row[id]} />,
  }
}

function volumeColumn(id: keyof ReportRow, header: string): DataColumn<TableRow> {
  return {
    id,
    header,
    align: 'end',
    sortValue: (row) => Number(row[id] ?? 0),
    text: (row) => formatVolumeM3(row[id]) ?? cellText(row[id]),
    cell: (row) => <VolumeCell value={row[id]} />,
  }
}

function reasonCode(row: ReportRow): DisconnectionReasonCode | null {
  if (row.disconnection_eligible === 'true') return 'ELIGIBLE'
  if (isDisconnectionReason(row.disconnection_reason)) return row.disconnection_reason
  return null
}

function reasonLabel(row: ReportRow, t: Translator): string {
  const code = reasonCode(row)
  if (code) return t(REASON_KEY[code])
  return row.disconnection_reason ?? ''
}

function ReasonBadge({ row, t }: { row: ReportRow; t: Translator }) {
  const code = reasonCode(row)
  if (!code) return <>{row.disconnection_reason || '—'}</>
  return <Indicator tone={reasonTone(code)} icon={code === 'ELIGIBLE' ? 'check' : 'alert'} label={t(REASON_KEY[code])} />
}

function PaymentStatus({ value }: { value: string | null | undefined }) {
  if (value === 'UNMATCHED' || value === 'REVERSED') return <StatusBadge status={value as BadgeStatus} />
  return <>{value || '—'}</>
}

function Stamp({ value }: { value: string | null | undefined }) {
  if (!value) return <>—</>
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return <>{value}</>
  return <DateTime value={date} />
}

function tariffLabel(value: string | null | undefined, t: Translator): string {
  if (!value) return ''
  if (value in TARIFF_KEY) return t(TARIFF_KEY[value as keyof typeof TARIFF_KEY])
  return value
}

function flagLabels(value: string | null | undefined, t: Translator): string[] {
  if (!value) return []
  return value
    .split('|')
    .map((flag) => flag.trim())
    .filter(Boolean)
    .map((flag) => {
      if (flag === 'ESTIMATED') return t('reports.flag.ESTIMATED')
      const key = READING_FLAG[flag]
      return key ? t(key) : flag
    })
}

function FlagList({ value, t }: { value: string | null | undefined; t: Translator }) {
  const flags = value?.split('|').map((flag) => flag.trim()).filter(Boolean) ?? []
  if (flags.length === 0) return <>—</>
  return (
    <span className="flex flex-wrap gap-1">
      {flags.map((flag) => (
        <Indicator
          key={flag}
          tone={flag === 'ESTIMATED' ? 'pending' : 'overdue'}
          icon={flag === 'ESTIMATED' ? 'info' : 'alert'}
          label={flag === 'ESTIMATED' ? t('reports.flag.ESTIMATED') : READING_FLAG[flag] ? t(READING_FLAG[flag]) : flag}
        />
      ))}
    </span>
  )
}

function httpPhase(error: unknown): 'unauthorized' | 'forbidden' | 'error' {
  if (error instanceof HttpError && error.status === 401) return 'unauthorized'
  if (error instanceof HttpError && error.status === 403) return 'forbidden'
  return 'error'
}

function phaseOf(mePending: boolean, meError: unknown, role: string | undefined, reportPending: boolean, reportError: unknown, rowCount: number | null): Phase {
  if (mePending) return 'loading'
  if (meError) return httpPhase(meError)
  if (role === 'READER') return 'forbidden'
  if (reportPending) return 'loading'
  if (reportError) return httpPhase(reportError)
  if (rowCount === 0) return 'empty'
  return 'ready'
}

export default function ReportsPage() {
  const t = useReportText()
  const params = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const raw = params.report
  const report: ReportId = isReportId(raw) ? raw : 'collections-by-day'
  const search = searchParams.toString()
  const filters = filtersFromSearch(new URLSearchParams(search))
  const query: ReportRequestQuery = queryFromFilters(report, filters)
  const me = useQuery({ queryKey: ['admin', 'me'], queryFn: getAdminMe })
  const denied = me.data?.role === 'READER'
  const reportQuery = useQuery({
    queryKey: ['admin', 'report', report, query],
    queryFn: () => getReport(report, query),
    enabled: Boolean(me.data) && !denied && isReportId(raw),
  })
  const [downloading, setDownloading] = useState(false)
  const [csvMessage, setCsvMessage] = useState('')
  const [csvAlert, setCsvAlert] = useState(false)

  useEffect(() => {
    if (isReportId(raw)) return
    const nextFilters = filtersFromSearch(new URLSearchParams(search))
    navigate(
      { pathname: '/reports/collections-by-day', search: searchFromFilters('collections-by-day', nextFilters) },
      { replace: true },
    )
  }, [navigate, raw, search])

  const rows = reportQuery.data?.rows ?? []
  const phase = phaseOf(
    me.isPending,
    me.isError ? me.error : null,
    me.data?.role,
    reportQuery.isPending,
    reportQuery.isError ? reportQuery.error : null,
    reportQuery.data ? rows.length : null,
  )

  async function download() {
    setDownloading(true)
    setCsvAlert(false)
    setCsvMessage(t('reports.csv.preparing'))
    try {
      const filename = await downloadReportCsv(report, query)
      setCsvMessage(`${t('reports.csv.ready')} ${filename}`)
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 0
      setCsvAlert(true)
      if (status === 401) setCsvMessage(t('reports.csv.unauthorized'))
      else if (status === 403) setCsvMessage(t('reports.csv.forbidden'))
      else setCsvMessage(t('reports.csv.error'))
    } finally {
      setDownloading(false)
    }
  }

  return (
    <ReportsView
      report={report}
      filters={filters}
      phase={phase}
      rows={rows}
      generatedAt={reportQuery.data?.generated_at ?? null}
      onRetry={() => {
        if (me.isError) void me.refetch()
        else void reportQuery.refetch()
      }}
      onReport={(next) => {
        navigate({ pathname: `/reports/${next}`, search: searchFromFilters(next, filters) })
      }}
      onApply={(next) => {
        navigate({ pathname: `/reports/${report}`, search: searchFromFilters(report, next) })
      }}
      onDownload={() => void download()}
      downloading={downloading}
      csvMessage={csvMessage}
      csvAlert={csvAlert}
    />
  )
}
