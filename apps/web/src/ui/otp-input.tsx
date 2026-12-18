import { useId, useRef } from 'react'
import { cx } from './cx'
import { focusClass } from './field'
import { useUiText } from './text'

export interface OtpInputProps {
  value: string
  onChange: (value: string) => void
  length?: number
  label?: string
  helper?: string
  error?: string
  id?: string
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '')
}

export function OtpInput({ value, onChange, length = 6, label, helper, error, id }: OtpInputProps) {
  const t = useUiText()
  const generatedId = useId()
  const labelId = id ?? generatedId
  const helperId = `${labelId}-helper`
  const errorId = `${labelId}-error`
  const inputs = useRef<Array<HTMLInputElement | null>>([])
  const labelText = label ?? t('ui.otp.label')
  const helperText = helper ?? t('ui.otp.helper')
  const describedBy = [error ? errorId : undefined, helperText ? helperId : undefined].filter(Boolean).join(' ') || undefined

  function commit(next: string, focusIndex: number) {
    const cleaned = digitsOnly(next).slice(0, length)
    onChange(cleaned)
    const target = Math.min(Math.max(focusIndex, 0), length - 1)
    queueMicrotask(() => inputs.current[target]?.focus())
  }

  function writeAt(index: number, raw: string) {
    const incoming = digitsOnly(raw)
    if (incoming.length > 1) {
      const chars = Array.from({ length }, (_, slot) => value[slot] ?? '')
      for (let offset = 0; offset < incoming.length && index + offset < length; offset += 1) {
        chars[index + offset] = incoming.charAt(offset)
      }
      const next = chars.join('').replace(/\D/g, '')
      commit(next, Math.min(index + incoming.length, length - 1))
      return
    }
    if (incoming.length === 0) {
      const chars = Array.from({ length }, (_, slot) => value[slot] ?? '')
      chars[index] = ''
      onChange(chars.join('').replace(/\D/g, ''))
      return
    }
    const chars = Array.from({ length }, (_, slot) => value[slot] ?? '')
    chars[index] = incoming
    const next = chars.join('').replace(/\D/g, '')
    commit(next, Math.min(index + 1, length - 1))
  }

  return (
    <div className="flex w-full max-w-full flex-col gap-2">
      <p id={labelId} className="text-label text-text font-medium">
        {labelText}
      </p>
      <div role="group" aria-labelledby={labelId} className="flex flex-wrap gap-2">
        {Array.from({ length }, (_, index) => (
          <input
            key={index}
            ref={(node) => {
              inputs.current[index] = node
            }}
            value={value[index] ?? ''}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoCapitalize="off"
            spellCheck={false}
            name={index === 0 ? 'one-time-code' : undefined}
            aria-label={`${t('ui.otp.digit')} ${index + 1}`}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={cx(
              'bg-surface text-text text-title h-14 w-12 min-h-tap min-w-tap rounded-md border text-center font-medium tabular-nums',
              error ? 'border-failed-fg' : 'border-border',
              focusClass,
            )}
            onChange={(event) => writeAt(index, event.target.value)}
            onPaste={(event) => {
              const text = event.clipboardData.getData('text')
              if (!digitsOnly(text)) return
              event.preventDefault()
              writeAt(index, text)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Backspace' && !value[index] && index > 0) {
                event.preventDefault()
                const chars = Array.from({ length }, (_, slot) => value[slot] ?? '')
                chars[index - 1] = ''
                onChange(chars.join('').replace(/\D/g, ''))
                inputs.current[index - 1]?.focus()
              }
              if (event.key === 'ArrowLeft' && index > 0) inputs.current[index - 1]?.focus()
              if (event.key === 'ArrowRight' && index < length - 1) inputs.current[index + 1]?.focus()
            }}
          />
        ))}
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-caption text-failed-fg">
          {error}
        </p>
      ) : null}
      {helperText ? (
        <p id={helperId} className="text-caption text-muted">
          {helperText}
        </p>
      ) : null}
    </div>
  )
}
