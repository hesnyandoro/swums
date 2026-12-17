import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { Button } from './button'
import { TextInput } from './text-input'
import { useUiText } from './text'

export interface ConfirmDialogProps {
  title?: string
  body?: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'default' | 'danger'
  onConfirm: (reason: string) => void
  onCancel: () => void
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  tone = 'default',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const t = useUiText()
  const titleId = useId()
  const bodyId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel
  const [reason, setReason] = useState('')
  const trimmed = reason.trim()
  const heading = title ?? t('ui.confirm.title')
  const description = body ?? t('ui.confirm.body')

  useEffect(() => {
    const dialog = dialogRef.current
    const previouslyFocused = document.activeElement
    dialog?.querySelector<HTMLInputElement>('input[name="reason"]')?.focus()

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancelRef.current()
        return
      }
      if (event.key !== 'Tab' || !dialog) return
      const focusable = [
        ...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input, textarea, select, a[href]'),
      ]
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus()
    }
  }, [])

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!trimmed) return
    onConfirm(trimmed)
  }

  return createPortal(
    <div
      className="scrim fixed inset-0 z-50 flex items-end justify-center p-4 sm:items-center"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        className="border-border bg-surface shadow-dialog w-full max-w-[480px] rounded-lg border p-6"
      >
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <h2 id={titleId} className="text-title text-text">
            {heading}
          </h2>
          <p id={bodyId} className="text-muted text-base">
            {description}
          </p>
          <TextInput
            label={t('ui.confirm.reason')}
            value={reason}
            onChange={setReason}
            placeholder={t('ui.confirm.placeholder')}
            helper={t('ui.confirm.help')}
            name="reason"
            autoFocus
          />
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="secondary" onClick={onCancel}>
              {cancelLabel ?? t('ui.confirm.cancel')}
            </Button>
            <Button type="submit" variant={tone === 'danger' ? 'danger' : 'primary'} disabled={!trimmed}>
              {confirmLabel ?? t('ui.confirm.confirm')}
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
