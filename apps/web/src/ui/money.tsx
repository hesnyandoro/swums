import { formatMoney, formatNairobi, useI18n } from '../i18n'

export function Money({ amount, fractionDigits = 0 }: { amount: number | string; fractionDigits?: 0 | 2 }) {
  const { locale } = useI18n()
  return <span className="tabular-nums">{formatMoney(amount, locale, fractionDigits)}</span>
}

export function DateTime({ value }: { value: Date }) {
  const { locale } = useI18n()
  return (
    <time dateTime={value.toISOString()} className="tabular-nums">
      {formatNairobi(value, locale)}
    </time>
  )
}
