import type { ReactNode } from 'react'
import { cx } from './cx'

export const focusClass =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-primary'

export function controlClass(invalid: boolean, warning = false): string {
  return cx(
    'bg-surface text-text w-full min-h-tap rounded-md border px-3 text-base disabled:opacity-60',
    invalid ? 'border-failed-fg' : warning ? 'border-pending-fg' : 'border-border',
    focusClass,
  )
}

export function useDescribedBy(id: string, helper?: string, error?: string, warning?: string) {
  const helperId = helper ? `${id}-helper` : undefined
  const errorId = error ? `${id}-error` : undefined
  const warningId = warning && !error ? `${id}-warning` : undefined
  const describedBy = [errorId, warningId, helperId].filter(Boolean).join(' ') || undefined
  return { helperId, errorId, warningId, describedBy, invalid: Boolean(error) }
}

export function FieldChrome({
  id,
  label,
  helper,
  error,
  warning,
  helperId,
  errorId,
  warningId,
  children,
}: {
  id: string
  label: string
  helper?: string
  error?: string
  warning?: string
  helperId?: string
  errorId?: string
  warningId?: string
  children: ReactNode
}) {
  return (
    <div className="flex w-full max-w-full flex-col gap-1">
      <label htmlFor={id} className="text-label text-text font-medium">
        {label}
      </label>
      {children}
      {error ? (
        <p id={errorId} role="alert" className="text-caption text-failed-fg">
          {error}
        </p>
      ) : null}
      {warning && !error ? (
        <p id={warningId} className="text-caption text-pending-fg">
          {warning}
        </p>
      ) : null}
      {helper ? (
        <p id={helperId} className="text-caption text-muted">
          {helper}
        </p>
      ) : null}
    </div>
  )
}
