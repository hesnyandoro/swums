import { useId } from 'react'
import { FieldChrome, controlClass, useDescribedBy } from './field'

export interface TextInputProps {
  id?: string
  label: string
  value: string
  onChange: (value: string) => void
  helper?: string
  error?: string
  placeholder?: string
  disabled?: boolean
  type?: 'text' | 'email' | 'tel'
  name?: string
  autoComplete?: string
  autoFocus?: boolean
}

export function TextInput({
  id,
  label,
  value,
  onChange,
  helper,
  error,
  placeholder,
  disabled,
  type = 'text',
  name,
  autoComplete,
  autoFocus,
}: TextInputProps) {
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
      <input
        id={fieldId}
        name={name}
        type={type}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        aria-invalid={described.invalid || undefined}
        aria-describedby={described.describedBy}
        className={controlClass(described.invalid)}
        onChange={(event) => onChange(event.target.value)}
      />
    </FieldChrome>
  )
}
