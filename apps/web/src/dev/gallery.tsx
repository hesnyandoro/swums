import { useState } from 'react'
import { LOCALES, LOCALE_LABELS, SAMPLE_INSTANT, isLocale, useI18n } from '../i18n'
import { useUiText } from '../ui/text'
import {
  Alert,
  BADGE_STATUS_LIST,
  Banner,
  BillingRunStepper,
  Button,
  ConfirmDialog,
  DataTable,
  DateTime,
  EmptyState,
  ErrorState,
  LoadingState,
  Money,
  NumericInput,
  OtpInput,
  PhotoCapture,
  Select,
  Skeleton,
  StatusBadge,
  Stepper,
  SyncBar,
  TextInput,
  Toast,
  type OutboxLabelState,
} from '../ui'

const OUTBOX: OutboxLabelState[] = ['QUEUED', 'SYNCING', 'SYNCED', 'REJECTED', 'CONFLICT']

interface SampleRow {
  id: string
  account: string
  name: string
  amount: number
  status: 'PAID' | 'OVERDUE'
}

const SAMPLE_ROWS: SampleRow[] = [
  { id: '1', account: 'H12', name: 'House, "H12"', amount: 3370, status: 'PAID' },
  { id: '2', account: 'H14', name: 'House H14', amount: 720, status: 'OVERDUE' },
]

export function UiGallery() {
  const { locale, setLocale, t: shellText } = useI18n()
  const t = useUiText()
  const [account, setAccount] = useState('H12')
  const [reading, setReading] = useState('1234')
  const [code, setCode] = useState('')
  const [status, setStatus] = useState('PAID')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [confirmed, setConfirmed] = useState('')

  return (
    <main data-testid="swums-ui-gallery" className="bg-surface text-text mx-auto flex max-w-5xl flex-col gap-8 p-4">
      <header className="flex flex-col gap-3">
        <h1 className="text-title text-primary">{t('ui.gallery.title')}</h1>
        <p className="text-muted max-w-prose">{t('ui.gallery.intro')}</p>
        <label className="block max-w-xs" htmlFor="gallery-locale">
          {shellText('shell.locale')}
          <select
            id="gallery-locale"
            className="border-border bg-surface mt-1 block min-h-tap w-full rounded-md border px-3"
            value={locale}
            onChange={(event) => {
              if (isLocale(event.target.value)) setLocale(event.target.value)
            }}
          >
            {LOCALES.map((codeName) => (
              <option key={codeName} value={codeName}>
                {LOCALE_LABELS[codeName]}
              </option>
            ))}
          </select>
        </label>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">{t('ui.gallery.button')}</h2>
        <div className="flex flex-wrap gap-3">
          <Button>{t('ui.gallery.primary')}</Button>
          <Button variant="field">{t('ui.gallery.field')}</Button>
          <Button variant="secondary">{t('ui.gallery.secondary')}</Button>
          <Button variant="danger">{t('ui.gallery.danger')}</Button>
          <Button variant="ghost">{t('ui.gallery.ghost')}</Button>
          <Button disabled>{t('ui.gallery.primary')}</Button>
          <Button loading>{t('ui.gallery.primary')}</Button>
          <Button size="lg">{t('ui.gallery.primary')}</Button>
        </div>
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-title">{t('ui.gallery.inputs')}</h2>
        <TextInput
          label={t('ui.gallery.account')}
          value={account}
          onChange={setAccount}
          helper={t('ui.gallery.textHelper')}
        />
        <TextInput
          label={t('ui.gallery.account')}
          value=""
          onChange={() => undefined}
          error={t('ui.gallery.textError')}
        />
        <NumericInput
          label={t('ui.gallery.meter')}
          value={reading}
          onChange={setReading}
          variant="meter"
          suffix={t('ui.gallery.unit')}
          helper={t('ui.gallery.numericHelper')}
          warning={t('ui.gallery.numericWarning')}
        />
        <OtpInput value={code} onChange={setCode} />
      </section>

      <section className="flex max-w-sm flex-col gap-3">
        <h2 className="text-title">{t('ui.gallery.select')}</h2>
        <Select
          label={t('ui.gallery.select')}
          value={status}
          onChange={setStatus}
          helper={t('ui.gallery.selectHelper')}
          options={[
            { value: 'PAID', label: t('ui.status.paid') },
            { value: 'OVERDUE', label: t('ui.status.overdue') },
            { value: 'PARTIAL', label: t('ui.status.partial') },
          ]}
        />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">{t('ui.gallery.badge')}</h2>
        <div className="flex flex-wrap gap-2">
          {BADGE_STATUS_LIST.map((item) => (
            <StatusBadge key={item} status={item} />
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">{t('ui.gallery.feedback')}</h2>
        <Alert tone="info">{t('ui.gallery.alertInfo')}</Alert>
        <Alert tone="warning">{t('ui.gallery.alertWarn')}</Alert>
        <Alert tone="error">{t('ui.gallery.alertError')}</Alert>
        <Banner tone="offline">{t('ui.gallery.bannerOffline')}</Banner>
        <Banner tone="success">{t('ui.gallery.toast')}</Banner>
        <Toast onDismiss={() => undefined}>{t('ui.gallery.toast')}</Toast>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">{t('ui.gallery.table')}</h2>
        <DataTable
          filename="readings.csv"
          rows={SAMPLE_ROWS}
          getRowKey={(row) => row.id}
          filters={[
            {
              id: 'status',
              label: t('ui.gallery.select'),
              options: [
                { value: 'all', label: t('ui.table.all') },
                { value: 'PAID', label: t('ui.status.paid') },
                { value: 'OVERDUE', label: t('ui.status.overdue') },
              ],
              match: (row, value) => value === 'all' || row.status === value,
            },
          ]}
          columns={[
            {
              id: 'account',
              header: t('ui.gallery.account'),
              cell: (row) => row.account,
              text: (row) => row.account,
            },
            {
              id: 'name',
              header: t('ui.gallery.name'),
              cell: (row) => row.name,
              text: (row) => row.name,
            },
            {
              id: 'amount',
              header: t('ui.gallery.amount'),
              align: 'end',
              cell: (row) => <Money amount={row.amount} />,
              text: (row) => String(row.amount),
              sortValue: (row) => row.amount,
            },
            {
              id: 'status',
              header: t('ui.gallery.badge'),
              cell: (row) => <StatusBadge status={row.status} />,
              text: (row) => row.status,
            },
          ]}
        />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-title">{t('ui.gallery.money')}</h2>
        <p>
          <Money amount={3370} />
        </p>
        <p>
          <Money amount="720.14" fractionDigits={2} />
        </p>
        <p>
          <DateTime value={SAMPLE_INSTANT} />
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">{t('ui.gallery.stepper')}</h2>
        <BillingRunStepper current="approve" />
        <Stepper
          steps={[
            { id: 'done', label: t('ui.step.draft'), state: 'completed' },
            { id: 'now', label: t('ui.step.calculate'), state: 'error' },
            { id: 'next', label: t('ui.step.approve'), state: 'warning' },
            { id: 'later', label: t('ui.step.post'), state: 'upcoming' },
          ]}
        />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">{t('ui.gallery.confirm')}</h2>
        <Button onClick={() => setConfirmOpen(true)}>{t('ui.gallery.openConfirm')}</Button>
        {confirmed ? <p role="status">{confirmed}</p> : null}
        {confirmOpen ? (
          <ConfirmDialog
            tone="danger"
            onCancel={() => setConfirmOpen(false)}
            onConfirm={(reason) => {
              setConfirmed(reason)
              setConfirmOpen(false)
            }}
          />
        ) : null}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">{t('ui.gallery.sync')}</h2>
        {OUTBOX.map((state) => (
          <SyncBar key={state} state={state} unsentCount={state === 'SYNCED' ? 0 : 2} onSyncNow={() => undefined} />
        ))}
        <SyncBar state="QUEUED" unsentCount={1} connection="sign-in" onSyncNow={() => undefined} />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">{t('ui.gallery.photo')}</h2>
        <PhotoCapture />
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-title">{t('ui.gallery.states')}</h2>
        <EmptyState />
        <LoadingState />
        <ErrorState onRetry={() => undefined} />
        <Skeleton />
      </section>
    </main>
  )
}
