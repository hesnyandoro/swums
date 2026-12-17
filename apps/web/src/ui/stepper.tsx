import type { UiMessageKey } from './messages'
import { Icon, type IconName } from './icons'
import { useUiText } from './text'

export type StepState = 'completed' | 'current' | 'upcoming' | 'error' | 'warning'

export interface StepItem {
  id: string
  label: string
  state: StepState
}

const STATE_KEY: Record<StepState, UiMessageKey> = {
  completed: 'ui.step.done',
  current: 'ui.step.current',
  upcoming: 'ui.step.upcoming',
  error: 'ui.step.error',
  warning: 'ui.step.warning',
}

const STATE_ICON: Record<StepState, IconName> = {
  completed: 'check',
  current: 'circle-dot',
  upcoming: 'circle',
  error: 'x',
  warning: 'alert',
}

export const BILLING_RUN_STEPS = ['draft', 'calculate', 'approve', 'post', 'dispatch'] as const
export type BillingRunStepId = (typeof BILLING_RUN_STEPS)[number]

const BILLING_LABEL: Record<BillingRunStepId, UiMessageKey> = {
  draft: 'ui.step.draft',
  calculate: 'ui.step.calculate',
  approve: 'ui.step.approve',
  post: 'ui.step.post',
  dispatch: 'ui.step.dispatch',
}

export function Stepper({ steps }: { steps: readonly StepItem[] }) {
  const t = useUiText()
  return (
    <ol className="flex flex-col gap-1">
      {steps.map((step) => {
        const active = step.state === 'current' || step.state === 'error' || step.state === 'warning'
        return (
          <li key={step.id} aria-current={active ? 'step' : undefined} className="flex min-h-tap items-center gap-2">
            <Icon name={STATE_ICON[step.state]} size={20} />
            <span className="font-medium">{step.label}</span>
            <span className="text-caption text-muted">{t(STATE_KEY[step.state])}</span>
          </li>
        )
      })}
    </ol>
  )
}

export function BillingRunStepper({
  current,
  problem,
}: {
  current: BillingRunStepId
  problem?: 'error' | 'warning'
}) {
  const t = useUiText()
  const currentIndex = BILLING_RUN_STEPS.indexOf(current)
  const steps: StepItem[] = BILLING_RUN_STEPS.map((id, index) => {
    let state: StepState = 'upcoming'
    if (index < currentIndex) state = 'completed'
    else if (index === currentIndex) state = problem ?? 'current'
    return { id, label: t(BILLING_LABEL[id]), state }
  })
  return <Stepper steps={steps} />
}
