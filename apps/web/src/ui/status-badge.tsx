import type { UiMessageKey } from './messages'
import { cx } from './cx'
import { Icon, type IconName } from './icons'
import { useUiText } from './text'

export type StatusTone = 'paid' | 'overdue' | 'pending' | 'failed' | 'partial' | 'neutral'

const TONE_CLASS: Record<StatusTone, string> = {
  paid: 'bg-paid-bg text-paid-fg',
  overdue: 'bg-overdue-bg text-overdue-fg',
  pending: 'bg-pending-bg text-pending-fg',
  failed: 'bg-failed-bg text-failed-fg',
  partial: 'bg-partial-bg text-partial-fg',
  neutral: 'bg-neutral-bg text-neutral-fg',
}

interface BadgeSpec {
  tone: StatusTone
  icon: IconName
  label: UiMessageKey
}

/**
 * Every badge pairs an icon with text. Tones use the design-system pairs
 * (paid, overdue, pending, failed, partial, plus neutral for draft/unpaid).
 * Outbox QUEUED / SYNCING / SYNCED / CONFLICT use the reader labels.
 */
export const BADGE_STATUSES = {
  PAID: { tone: 'paid', icon: 'check', label: 'ui.status.paid' },
  PARTIAL: { tone: 'partial', icon: 'pie', label: 'ui.status.partial' },
  UNPAID: { tone: 'neutral', icon: 'circle', label: 'ui.status.unpaid' },
  OVERDUE: { tone: 'overdue', icon: 'alert', label: 'ui.status.overdue' },
  PENDING: { tone: 'pending', icon: 'clock', label: 'ui.status.pending' },
  FAILED: { tone: 'failed', icon: 'x', label: 'ui.status.failed' },
  DRAFT: { tone: 'neutral', icon: 'circle', label: 'ui.status.draft' },
  QUEUED: { tone: 'pending', icon: 'smartphone', label: 'ui.sync.queued' },
  SENDING: { tone: 'pending', icon: 'refresh', label: 'ui.sync.syncing' },
  SENT: { tone: 'partial', icon: 'check', label: 'ui.sync.synced' },
  DELIVERED: { tone: 'paid', icon: 'check', label: 'ui.status.delivered' },
  SYNCING: { tone: 'pending', icon: 'refresh', label: 'ui.sync.syncing' },
  SYNCED: { tone: 'paid', icon: 'check', label: 'ui.sync.synced' },
  REJECTED: { tone: 'failed', icon: 'x', label: 'ui.status.rejected' },
  FIX_NEEDED: { tone: 'failed', icon: 'alert', label: 'ui.sync.rejected' },
  CONFLICT: { tone: 'partial', icon: 'info', label: 'ui.sync.conflict' },
  UNMATCHED: { tone: 'pending', icon: 'alert', label: 'ui.status.unmatched' },
  REVERSED: { tone: 'overdue', icon: 'refresh', label: 'ui.status.reversed' },
  REREAD_REQUESTED: { tone: 'pending', icon: 'refresh', label: 'ui.status.reread' },
  SUPERSEDED: { tone: 'neutral', icon: 'circle', label: 'ui.status.superseded' },
  APPROVED: { tone: 'paid', icon: 'check', label: 'ui.status.approved' },
  CONFIRMING: { tone: 'pending', icon: 'clock', label: 'ui.status.confirming' },
  DISMISSED: { tone: 'neutral', icon: 'circle', label: 'ui.status.dismissed' },
  LOCKED: { tone: 'overdue', icon: 'lock', label: 'ui.status.locked' },
  RECONCILED: { tone: 'paid', icon: 'check', label: 'ui.status.reconciled' },
  NOT_RECONCILED: { tone: 'pending', icon: 'alert', label: 'ui.status.notReconciled' },
  AWAITING_STATEMENT: { tone: 'pending', icon: 'clock', label: 'ui.status.awaitingStatement' },
} as const satisfies Record<string, BadgeSpec>

export type BadgeStatus = keyof typeof BADGE_STATUSES
export const BADGE_STATUS_LIST = Object.keys(BADGE_STATUSES) as BadgeStatus[]

export function StatusBadge({ status }: { status: BadgeStatus }) {
  const t = useUiText()
  const spec = BADGE_STATUSES[status]
  return (
    <span
      data-testid="status-badge"
      data-status={status}
      className={cx(
        'text-label inline-flex items-center gap-1 rounded-sm px-2 py-0.5 font-medium whitespace-normal',
        TONE_CLASS[spec.tone],
      )}
    >
      <Icon name={spec.icon} />
      <span>{t(spec.label)}</span>
    </span>
  )
}
