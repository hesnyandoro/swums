import { useId } from 'react'
import { cx } from './cx'
import { FieldChrome, controlClass, useDescribedBy } from './field'

export interface NumericInputProps {
  id?: string
  label: string
  value: string
  onChange: (value: string) => void
  helper?: string
  error?: string
  warning?: string
  /** Meter readings use 28px–32px tabular digits. */
  variant?: 'default' | 'meter'
  disabled?: boolean
  suffix?: string
  name?: string
}

export function NumericInput({
  id,
  label,
  value,
  onChange,
  helper,
  error,
  warning,
  variant = 'default',
  disabled,
  suffix,
  name,
}: NumericInputProps) {
  const generatedId = useId()
  const fieldId = id ?? generatedId
  const described = useDescribedBy(fieldId, helper, error, warning)
  const meter = variant === 'meter'
  return (
    <FieldChrome
      id={fieldId}
      label={label}
      helper={helper}
      error={error}
      warning={warning}
      helperId={described.helperId}
      errorId={described.errorId}
      warningId={described.warningId}
    >
      <div className="flex items-center gap-2">
        <input
          id={fieldId}
          name={name}
          type="text"
          inputMode={meter ? 'decimal' : 'numeric'}
          autoComplete="off"
          value={value}
          disabled={disabled}
          aria-invalid={described.invalid || undefined}
          aria-describedby={described.describedBy}
          className={cx(
            controlClass(described.invalid, Boolean(warning) && !error),
            'tabular-nums',
            meter && 'reading-digits text-reading-digits',
          )}
          onChange={(event) => onChange(event.target.value)}
        />
        {suffix ? <span className="text-muted text-base">{suffix}</span> : null}
      </div>
    </FieldChrome>
  )
}
