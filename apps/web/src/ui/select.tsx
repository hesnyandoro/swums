import { useId } from 'react'
import { FieldChrome, controlClass, useDescribedBy } from './field'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

export interface SelectProps {
  id?: string
  label: string
  value: string
  onChange: (value: string) => void
  options: readonly SelectOption[]
  helper?: string
  error?: string
  disabled?: boolean
  name?: string
}

export function Select({ id, label, value, onChange, options, helper, error, disabled, name }: SelectProps) {
  const generatedId = useId()
  const fieldId = id ?? generatedId
  const described = useDescribedBy(fieldId, helper, error)
  return (
    <FieldChrome
      id={fieldId}
      label={label}
      helper={helper}
      error={error}
      helperId={described.helperId}
      errorId={described.errorId}
    >
      <select
        id={fieldId}
        name={name}
        value={value}
        disabled={disabled}
        aria-invalid={described.invalid || undefined}
        aria-describedby={described.describedBy}
        className={controlClass(described.invalid)}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldChrome>
  )
}
