import { Icon } from './icons'
import { Button } from './button'
import { useUiText } from './text'

export function EmptyState({ title, detail }: { title?: string; detail?: string }) {
  const t = useUiText()
  return (
    <div role="status" className="flex flex-col items-start gap-2 py-6">
      <Icon name="inbox" size={24} />
      <p className="text-title">{title ?? t('ui.state.empty')}</p>
      {detail ? <p className="text-muted max-w-prose">{detail}</p> : null}
    </div>
  )
}

export function LoadingState({ label }: { label?: string }) {
  const t = useUiText()
  const text = label ?? t('ui.state.loading')
  return (
    <div role="status" aria-live="polite" className="flex min-h-tap items-center gap-2">
      <Icon name="loader" size={20} className="motion-reduce:animate-none animate-spin" />
      <p>{text}</p>
    </div>
  )
}

export function ErrorState({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  const t = useUiText()
  return (
    <div role="alert" aria-live="assertive" className="flex flex-col items-start gap-3 py-4">
      <p className="text-failed-fg flex items-center gap-2">
        <Icon name="alert" size={20} />
        {message ?? t('ui.state.error')}
      </p>
      {onRetry ? (
        <Button variant="secondary" onClick={onRetry}>
          {t('ui.state.retry')}
        </Button>
      ) : null}
    </div>
  )
}

export function Skeleton({ lines = 3 }: { lines?: number }) {
  const t = useUiText()
  return (
    <div aria-busy="true" className="flex flex-col gap-2 py-2">
      <p className="sr-only" role="status" aria-live="polite">
        {t('ui.state.loading')}
      </p>
      {Array.from({ length: lines }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="bg-surface-alt h-4 w-full rounded-sm motion-safe:animate-pulse"
        />
      ))}
    </div>
  )
}
