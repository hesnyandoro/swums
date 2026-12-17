import type { UiMessageKey } from './messages'
import { plural, useI18n } from '../i18n'
import { useUiText } from './text'
import { Button } from './button'
import { Icon, type IconName } from './icons'

/** Reader outbox labels from the design system. CONFLICT is "Sent to office", not a failure. */
export const OUTBOX_LABEL_KEY = {
  QUEUED: 'ui.sync.queued',
  SYNCING: 'ui.sync.syncing',
  SYNCED: 'ui.sync.synced',
  REJECTED: 'ui.sync.rejected',
  CONFLICT: 'ui.sync.conflict',
} as const satisfies Record<string, UiMessageKey>

export type OutboxLabelState = keyof typeof OUTBOX_LABEL_KEY
export type SyncConnection = 'online' | 'offline' | 'syncing' | 'sign-in'

const STATE_ICON: Record<OutboxLabelState, IconName> = {
  QUEUED: 'smartphone',
  SYNCING: 'refresh',
  SYNCED: 'check',
  REJECTED: 'alert',
  CONFLICT: 'info',
}

export function UnsentBadge({ count }: { count: number }) {
  const { locale } = useI18n()
  return (
    <span className="bg-pending-bg text-pending-fg text-label inline-flex min-h-tap items-center gap-1 rounded-sm px-2 font-medium">
      <Icon name="smartphone" />
      <span>{plural(locale, 'shell.unsent', count)}</span>
    </span>
  )
}

export function SyncBar({
  state,
  unsentCount,
  onSyncNow,
  connection = 'online',
}: {
  state: OutboxLabelState
  unsentCount: number
  onSyncNow: () => void
  connection?: SyncConnection
}) {
  const t = useUiText()
  const label = t(OUTBOX_LABEL_KEY[state])
  const assertive = state === 'REJECTED' || connection === 'offline' || connection === 'sign-in'
  const connectionLabel =
    connection === 'offline' ? t('ui.sync.offline')
    : connection === 'sign-in' ? t('ui.sync.signIn')
    : connection === 'syncing' ? t('ui.sync.syncing')
    : t('ui.sync.online')

  return (
    <section aria-label={t('ui.sync.region')} className="border-border bg-surface flex flex-wrap items-center gap-3 border-y px-4 py-2">
      <div
        role={assertive ? 'alert' : 'status'}
        aria-live={assertive ? 'assertive' : 'polite'}
        className="flex flex-wrap items-center gap-3"
      >
        <span className="inline-flex items-center gap-2 font-medium">
          <Icon name={STATE_ICON[state]} size={20} />
          {label}
        </span>
        <span className="text-caption text-muted">{connectionLabel}</span>
        <UnsentBadge count={unsentCount} />
      </div>
      <Button variant="field" onClick={onSyncNow} disabled={connection === 'sign-in'}>
        {t('ui.sync.now')}
      </Button>
    </section>
  )
}
