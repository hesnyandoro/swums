import type { ImportPreview } from '@swums/api-contract'
import { useMutation } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Alert, Button, EmptyState, Money, Stepper, downloadCsv, type StepItem } from '../../ui'
import { controlClass } from '../../ui/field'
import { staffErrorKey } from '../errors'
import { canConfirmImport, csvOpeningReadingIssues, formatVolumeM3 } from '../rules'
import { useM3Text, type M3Key } from '../m3-copy'
import {
  confirmAccountImport,
  getAccountImportTemplate,
  previewAccountImport,
  type AccountImportResult,
} from '../m3-api'

const STEP_KEY = {
  template: 'import.stepTemplate',
  preview: 'import.stepPreview',
  confirm: 'import.stepConfirm',
} as const satisfies Record<string, M3Key>

export interface AccountImportViewProps {
  preview: ImportPreview | null
  previewedCsv: string | null
  result: AccountImportResult | null
  errorMessage: string | null
  busy?: boolean
  onDownload: () => void
  onPreview: (csv: string) => void
  onConfirm: () => void
}

export function AccountImportView({
  preview,
  previewedCsv,
  result,
  errorMessage,
  busy = false,
  onDownload,
  onPreview,
  onConfirm,
}: AccountImportViewProps) {
  const t = useM3Text()
  const [csv, setCsv] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const stage = result ? 'confirm' : preview ? 'preview' : 'template'
  const order = ['template', 'preview', 'confirm'] as const
  const current = order.indexOf(stage)
  const steps: StepItem[] = order.map((id, index) => ({
    id,
    label: t(STEP_KEY[id]),
    state: index < current ? 'completed' : index === current ? 'current' : 'upcoming',
  }))
  const matches = previewedCsv !== null && previewedCsv === csv
  const confirmable = canConfirmImport(preview, matches)

  return (
    <section className="flex flex-col gap-4">
      <header>
        <h2 className="text-title">{t('import.title')}</h2>
        <p className="text-muted mt-1 max-w-prose">{t('import.lede')}</p>
      </header>
      <Stepper steps={steps} />
      {errorMessage ? <Alert tone="error">{errorMessage}</Alert> : null}
      {localError ? <Alert tone="warning">{localError}</Alert> : null}
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" onClick={onDownload} disabled={busy}>
          {t('import.download')}
        </Button>
      </div>
      <form
        className="flex max-w-3xl flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          const check = csvOpeningReadingIssues(csv)
          if (check.missingHeader) {
            setLocalError(t('import.header'))
            return
          }
          if (check.issues.length > 0) {
            setLocalError(`${t('import.decimal')} ${check.issues.map((issue) => issue.row).join(', ')}`)
            return
          }
          setLocalError(null)
          onPreview(csv)
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor="account-csv" className="text-label">
            {t('import.csv')}
          </label>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            aria-label={t('import.stepTemplate')}
            className="min-h-tap"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (!file) return
              void file.text().then(setCsv)
            }}
          />
          <textarea
            id="account-csv"
            value={csv}
            onChange={(event) => setCsv(event.target.value)}
            className={`${controlClass(Boolean(localError))} min-h-40 font-mono`}
          />
        </div>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={busy || csv.trim().length === 0}>
            {t('import.preview')}
          </Button>
          <Button type="button" variant="secondary" onClick={onConfirm} disabled={busy || !confirmable}>
            {t('import.confirm')}
          </Button>
        </div>
      </form>
      <p className="text-muted max-w-prose">{t('import.atomic')}</p>
      {result ? (
        <Alert tone="success">
          {t('import.done')}: {result.imported}
          {result.net_opening_balance_kes ? (
            <>
              {' '}
              · {t('import.net')} <Money amount={result.net_opening_balance_kes} fractionDigits={2} />
            </>
          ) : null}
        </Alert>
      ) : null}
      {preview ? (
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Kpi label={t('import.validLabel')} value={String(preview.valid_count)} />
            <Kpi label={t('import.errorLabel')} value={String(preview.error_count)} />
          </div>
          {preview.totals ? (
            <section aria-label={t('import.opening')} className="grid gap-3 sm:grid-cols-3">
              <Kpi label={t('import.debit')} value="" money={preview.totals.debit_opening_balance_kes} />
              <Kpi label={t('import.credit')} value="" money={preview.totals.credit_opening_balance_kes} />
              <Kpi label={t('import.net')} value="" money={preview.totals.net_opening_balance_kes} />
            </section>
          ) : null}
          {preview.rows.length === 0 ? <EmptyState title={t('import.errorLabel')} /> : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-base">
                <thead className="bg-surface-alt">
                  <tr>
                    <th scope="col" className="p-2 text-start">{t('import.col.row')}</th>
                    <th scope="col" className="p-2 text-start">{t('import.col.account')}</th>
                    <th scope="col" className="p-2 text-start">{t('import.col.reading')}</th>
                    <th scope="col" className="p-2 text-start">{t('import.col.balance')}</th>
                    <th scope="col" className="p-2 text-start">{t('import.col.issues')}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => {
                    const reading = row.normalized?.opening_reading_m3 ?? ''
                    const balance = row.normalized?.opening_balance_kes ?? ''
                    return (
                      <tr key={row.row_no} className="border-divider border-t">
                        <td className="p-2 tabular-nums">{row.row_no}</td>
                        <td className="p-2">{row.normalized?.account_number ?? row.key ?? '—'}</td>
                        <td className="p-2 tabular-nums" data-testid={`reading-${row.row_no}`}>
                          {reading ? formatVolumeM3(reading) ?? reading : '—'}
                        </td>
                        <td className="p-2">{balance ? <Money amount={balance} fractionDigits={2} /> : '—'}</td>
                        <td className="p-2">{[...row.errors, ...(row.warnings ?? [])].join('; ') || '—'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </section>
  )
}

function Kpi({ label, value, money }: { label: string; value: string; money?: string }) {
  return (
    <div className="border-border rounded-md border p-3">
      <p className="text-title tabular-nums">{money ? <Money amount={money} fractionDigits={2} /> : value}</p>
      <p className="text-caption text-muted">{label}</p>
    </div>
  )
}

export default function AccountImportPage() {
  const t = useM3Text()
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [previewedCsv, setPreviewedCsv] = useState<string | null>(null)
  const [result, setResult] = useState<AccountImportResult | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const idempotencyKey = useRef<string | null>(null)
  const download = useMutation({
    mutationFn: getAccountImportTemplate,
    onSuccess: (csv) => {
      setErrorMessage(null)
      downloadCsv('swums-account-import-template.csv', csv)
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const dryRun = useMutation({
    mutationFn: (csv: string) => previewAccountImport(csv),
    onSuccess: (next, csv) => {
      setPreview(next)
      setPreviewedCsv(csv)
      setResult(null)
      setErrorMessage(null)
      idempotencyKey.current = crypto.randomUUID()
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const confirm = useMutation({
    mutationFn: () => {
      if (!preview || previewedCsv === null || !idempotencyKey.current) {
        throw new Error('preview')
      }
      return confirmAccountImport({
        import_id: preview.import_id,
        csv: previewedCsv,
        content_sha256: preview.content_sha256,
        idempotencyKey: idempotencyKey.current,
      })
    },
    onSuccess: (next) => {
      setResult(next)
      setErrorMessage(null)
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })

  return (
    <AccountImportView
      preview={preview}
      previewedCsv={previewedCsv}
      result={result}
      errorMessage={errorMessage}
      busy={download.isPending || dryRun.isPending || confirm.isPending}
      onDownload={() => download.mutate()}
      onPreview={(csv) => dryRun.mutate(csv)}
      onConfirm={() => confirm.mutate()}
    />
  )
}
