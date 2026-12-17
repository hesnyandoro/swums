import type { ReactNode } from 'react'
import { cx } from './cx'
import { Icon, type IconName } from './icons'
import { Button } from './button'
import { useUiText } from './text'

export type FeedbackTone = 'info' | 'success' | 'warning' | 'error' | 'offline'

export function liveProps(tone: FeedbackTone): { role: 'status' | 'alert'; 'aria-live': 'polite' | 'assertive' } {
  if (tone === 'error' || tone === 'warning' || tone === 'offline') {
    return { role: 'alert', 'aria-live': 'assertive' }
  }
  return { role: 'status', 'aria-live': 'polite' }
}

function toneClass(tone: FeedbackTone): string {
  switch (tone) {
    case 'success':
      return 'bg-paid-bg text-paid-fg'
    case 'warning':
      return 'bg-pending-bg text-pending-fg'
    case 'error':
      return 'bg-failed-bg text-failed-fg'
    case 'offline':
      return 'bg-neutral-bg text-neutral-fg'
    case 'info':
      return 'bg-partial-bg text-partial-fg'
  }
}

function toneIcon(tone: FeedbackTone): IconName {
  switch (tone) {
    case 'success':
      return 'check'
    case 'warning':
      return 'alert'
    case 'error':
      return 'x'
    case 'offline':
      return 'alert'
    case 'info':
      return 'info'
  }
}

export function Alert({ tone, children }: { tone: FeedbackTone; children: ReactNode }) {
  return (
    <div {...liveProps(tone)} className={cx('flex items-start gap-2 rounded-md px-3 py-3', toneClass(tone))}>
      <Icon name={toneIcon(tone)} size={20} />
      <div className="min-w-0 flex-1 text-base">{children}</div>
    </div>
  )
}

export function Banner({ tone, children }: { tone: FeedbackTone; children: ReactNode }) {
  return (
    <div {...liveProps(tone)} className={cx('flex w-full items-start gap-2 px-4 py-3', toneClass(tone))}>
      <Icon name={toneIcon(tone)} size={20} />
      <div className="min-w-0 flex-1 text-base">{children}</div>
    </div>
  )
}

export function Toast({
  tone = 'success',
  children,
  onDismiss,
}: {
  tone?: FeedbackTone
  children: ReactNode
  onDismiss?: () => void
}) {
  const t = useUiText()
  return (
    <div
      {...liveProps(tone)}
      className="border-border bg-surface shadow-dialog flex w-full max-w-sm items-center gap-2 rounded-md border px-3 py-2"
    >
      <Icon name={toneIcon(tone)} size={20} className={tone === 'error' ? 'text-failed-fg' : 'text-paid-fg'} />
      <div className="text-text min-w-0 flex-1 text-base">{children}</div>
      {onDismiss ? (
        <Button variant="ghost" onClick={onDismiss}>
          {t('ui.dismiss')}
        </Button>
      ) : null}
    </div>
  )
}
