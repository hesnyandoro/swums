import type { BillingSettings, Tariff } from '@swums/api-contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useI18n } from '../../i18n'
import { Alert, Button, EmptyState, ErrorState, Skeleton, TextInput } from '../../ui'
import { getAdminMe } from '../api'
import { StaffBadge } from '../badge'
import { isSameApprover, staffErrorKey } from '../errors'
import { useM3Text, type M3Key } from '../m3-copy'
import { formatNairobiDate, formatVolumeM3, nextBillingSettings, tariffPublishDecision } from '../rules'
import { getBillingSettings, listApprovals, listTariffs, publishTariff, updateBillingSettings } from '../m3-api'

export interface TariffsViewProps {
  phase: 'loading' | 'error' | 'ready'
  onRetry?: () => void
  tariffs: readonly Tariff[]
  settings: BillingSettings | null
  meEmail: string
  adminCount: number
  draftedBy: Readonly<Record<string, string>>
  sameApproverIds: readonly string[]
  errorMessage: string | null
  busy?: boolean
  onPublish: (id: string) => void
  onSaveSettings: (body: Omit<BillingSettings, 'id'>) => void
}

export function TariffsView({
  phase,
  onRetry,
  tariffs,
  settings,
  meEmail,
  adminCount,
  draftedBy,
  sameApproverIds,
  errorMessage,
  busy = false,
  onPublish,
  onSaveSettings,
}: TariffsViewProps) {
  const t = useM3Text()
  const { locale } = useI18n()
  if (phase === 'loading') return <Skeleton lines={6} />
  if (phase === 'error') return <ErrorState onRetry={onRetry} />

  return (
    <section className="flex flex-col gap-8">
      <header>
        <h2 className="text-title">{t('tariffs.title')}</h2>
        <p className="text-muted mt-1 max-w-prose">{t('tariffs.lede')}</p>
      </header>
      {errorMessage ? <Alert tone="error">{errorMessage}</Alert> : null}
      {tariffs.length === 0 ? <EmptyState title={t('tariffs.empty')} /> : null}
      <ul className="flex flex-col gap-3">
        {tariffs.map((tariff) => {
          const decision = tariffPublishDecision({
            adminCount,
            draftedBy: draftedBy[tariff.id] ?? null,
            currentEmail: meEmail,
            status: tariff.status,
          })
          const blocked = sameApproverIds.includes(tariff.id) || (decision.visible && !decision.allowed)
          const modeKey: M3Key | null = !decision.visible
            ? null
            : blocked
              ? 'tariffs.multiBlocked'
              : decision.mode === 'multi'
                ? 'tariffs.multiAllowed'
                : decision.mode === 'unknown'
                  ? 'tariffs.unknown'
                  : 'tariffs.single'
          return (
            <li key={tariff.id} className="border-border flex flex-col gap-2 rounded-md border p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium">
                    {tariff.name} v{tariff.version}
                  </p>
                  <p className="text-caption text-muted">
                    {t('tariffs.col.effective')}: {formatNairobiDate(tariff.effective_date, locale)}
                    {tariff.published_by ? ` · ${t('tariffs.col.by')}: ${tariff.published_by}` : ''}
                  </p>
                </div>
                <StaffBadge status={tariff.status} />
              </div>
              <details>
                <summary className="min-h-tap flex cursor-pointer items-center font-medium">{t('tariffs.slabs')}</summary>
                <ul className="flex flex-col gap-1 ps-1">
                  {tariff.slabs.map((slab) => (
                    <li key={slab.slab_no} className="tabular-nums">
                      {slab.upper_m3 ? formatVolumeM3(slab.upper_m3) : t('tariffs.openEnded')} · {slab.rate_per_m3}
                    </li>
                  ))}
                </ul>
              </details>
              {modeKey ? (
                <p data-testid="approval-mode">{t(modeKey)}</p>
              ) : null}
              {decision.visible ? (
                <Button onClick={() => onPublish(tariff.id)} disabled={busy || blocked}>
                  {t('tariffs.publish')}
                </Button>
              ) : null}
            </li>
          )
        })}
      </ul>
      {settings ? <SettingsForm settings={settings} busy={busy} onSave={onSaveSettings} /> : null}
    </section>
  )
}

function SettingsForm({
  settings,
  busy,
  onSave,
}: {
  settings: BillingSettings
  busy: boolean
  onSave: (body: Omit<BillingSettings, 'id'>) => void
}) {
  const t = useM3Text()
  const [effectiveFrom, setEffectiveFrom] = useState(settings.effective_from)
  const [lateFee, setLateFee] = useState(settings.late_fee_kes)
  const [dueDay, setDueDay] = useState(String(settings.due_day))
  const next = nextBillingSettings(settings, { effective_from: effectiveFrom, late_fee_kes: lateFee, due_day: dueDay })

  return (
    <form
      aria-label={t('tariffs.settings')}
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (!next) return
        onSave(next)
      }}
    >
      <h3 className="text-title">{t('tariffs.settings')}</h3>
      <p className="text-muted max-w-prose">{t('tariffs.settingsHelp')}</p>
      <TextInput label={t('tariffs.effectiveFrom')} value={effectiveFrom} onChange={setEffectiveFrom} helper="YYYY-MM-DD" name="effective-from" />
      <TextInput label={t('tariffs.lateFee')} value={lateFee} onChange={setLateFee} name="late-fee" />
      <TextInput label={t('tariffs.dueDay')} value={dueDay} onChange={setDueDay} name="due-day" />
      <Button type="submit" disabled={!next || busy}>
        {t('tariffs.save')}
      </Button>
    </form>
  )
}

export default function TariffsPage() {
  const t = useM3Text()
  const queryClient = useQueryClient()
  const tariffs = useQuery({ queryKey: ['admin', 'tariffs'], queryFn: listTariffs })
  const settings = useQuery({ queryKey: ['admin', 'billing-settings'], queryFn: getBillingSettings })
  const me = useQuery({ queryKey: ['admin', 'me'], queryFn: getAdminMe })
  const approvals = useQuery({ queryKey: ['admin', 'approvals', 'PENDING'], queryFn: () => listApprovals('PENDING') })
  const [adminCount, setAdminCount] = useState(1)
  const [sameApproverIds, setSameApproverIds] = useState<string[]>([])
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const draftedBy: Record<string, string> = {}
  for (const item of approvals.data?.items ?? []) {
    if (item.kind === 'TARIFF_PUBLISH') draftedBy[item.subject_id] = item.requested_by
  }
  const publish = useMutation({
    mutationFn: (id: string) => publishTariff(id),
    onSuccess: () => {
      setErrorMessage(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'tariffs'] })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'approvals'] })
    },
    onError: (error, id) => {
      setErrorMessage(t(staffErrorKey(error)))
      if (isSameApprover(error)) {
        setAdminCount(2)
        setSameApproverIds((current) => (current.includes(id) ? current : [...current, id]))
      }
    },
  })
  const save = useMutation({
    mutationFn: (body: Omit<BillingSettings, 'id'>) => updateBillingSettings(body),
    onSuccess: () => {
      setErrorMessage(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'billing-settings'] })
    },
    onError: (error) => setErrorMessage(t(staffErrorKey(error))),
  })
  const phase = tariffs.isError ? 'error' : !tariffs.data ? 'loading' : 'ready'

  return (
    <TariffsView
      phase={phase}
      onRetry={() => void tariffs.refetch()}
      tariffs={tariffs.data?.items ?? []}
      settings={settings.data ?? null}
      meEmail={me.data?.email ?? ''}
      adminCount={adminCount}
      draftedBy={draftedBy}
      sameApproverIds={sameApproverIds}
      errorMessage={errorMessage}
      busy={publish.isPending || save.isPending}
      onPublish={(id) => publish.mutate(id)}
      onSaveSettings={(body) => save.mutate(body)}
    />
  )
}
