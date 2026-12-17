import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cx } from './cx'
import { focusClass } from './field'
import { Icon } from './icons'
import { useUiText } from './text'

export type ButtonVariant = 'primary' | 'field' | 'secondary' | 'danger' | 'ghost'
export type ButtonSize = 'md' | 'lg'

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-surface hover:bg-primary-field',
  field: 'bg-primary-field text-surface hover:bg-primary',
  secondary: 'bg-surface text-text border border-border hover:bg-surface-alt',
  danger: 'bg-overdue-fg text-surface hover:bg-failed-fg',
  ghost: 'bg-transparent text-primary hover:bg-surface-alt',
}

const SIZES: Record<ButtonSize, string> = {
  md: 'min-h-tap px-6 py-3 text-base',
  lg: 'min-h-14 px-6 py-4 text-title',
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  children: ReactNode
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  className,
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  const t = useUiText()
  const inactive = Boolean(disabled || loading)
  return (
    <button
      type={type}
      disabled={inactive}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex min-w-tap items-center justify-center gap-2 rounded-md text-center font-medium whitespace-normal',
        'disabled:cursor-not-allowed disabled:opacity-60',
        focusClass,
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {loading ? (
        <Icon name="loader" size={20} className="motion-reduce:animate-none animate-spin" />
      ) : null}
      {loading ? <span className="sr-only">{t('ui.button.loading')}</span> : null}
      {children}
    </button>
  )
}
