import { useId } from 'react'
import { focusClass } from '../ui/field'
import { DECIMAL_DIALS, digitsOnly, wholeDigitLimit, type VolumeIssue } from './volume'

const box =
  'reading-digits text-reading-digits w-full min-h-[calc(var(--tap-target)+var(--space-24))] rounded-md border-2 bg-surface px-3 font-bold tabular-nums'

export function ReadingInput({
  whole,
  decimal,
  dialDigits,
  onWhole,
  onDecimal,
  label,
  wholeLabel,
  decimalLabel,
  help,
  issue,
  issueText,
}: {
  whole: string
  decimal: string
  dialDigits: number
  onWhole: (value: string) => void
  onDecimal: (value: string) => void
  label: string
  wholeLabel: string
  decimalLabel: string
  help: string
  issue: VolumeIssue | null
  issueText: string | null
}) {
  const labelId = useId()
  const helpId = useId()
  const errorId = useId()
  const describedBy = issue ? `${errorId} ${helpId}` : helpId
  const wholeLimit = wholeDigitLimit(dialDigits)

  function applyWhole(raw: string) {
    const normalized = raw.replace(',', '.')
    if (normalized.includes('.')) {
      const [nextWhole, nextDecimal = ''] = normalized.split('.')
      onWhole(digitsOnly(nextWhole).slice(0, wholeLimit))
      onDecimal(digitsOnly(nextDecimal).slice(0, DECIMAL_DIALS))
      return
    }
    onWhole(digitsOnly(normalized).slice(0, wholeLimit))
  }

  return (
    <fieldset className="w-full">
      <legend id={labelId} className="text-label font-medium">
        {label}
      </legend>
      <div className="mt-2 flex items-end gap-2">
        <input
          aria-label={wholeLabel}
          aria-invalid={issue === 'whole' || issue === 'empty' || issue === 'precision' || undefined}
          aria-describedby={describedBy}
          inputMode="numeric"
          autoComplete="off"
          value={whole}
          maxLength={wholeLimit}
          onChange={(event) => applyWhole(event.target.value)}
          className={`${box} border-text text-text ${focusClass}`}
        />
        <span aria-hidden="true" className="text-reading-digits pb-2 font-bold">
          .
        </span>
        <input
          aria-label={decimalLabel}
          aria-invalid={issue === 'decimal' || undefined}
          aria-describedby={describedBy}
          inputMode="numeric"
          autoComplete="off"
          value={decimal}
          maxLength={DECIMAL_DIALS}
          onChange={(event) => onDecimal(digitsOnly(event.target.value).slice(0, DECIMAL_DIALS))}
          className={`${box} border-overdue-fg bg-overdue-bg text-overdue-fg max-w-28 ${focusClass}`}
        />
        <span className="text-reader text-muted pb-3">m³</span>
      </div>
      <p id={helpId} className="text-caption text-muted mt-2">
        {help}
      </p>
      {issue && issueText ? (
        <p id={errorId} role="alert" className="text-failed-fg mt-2">
          {issueText}
        </p>
      ) : null}
    </fieldset>
  )
}
