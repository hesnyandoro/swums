import { Money } from '../ui/money'
import { payableWholeShillings } from './money'

/** Ledger balance as KSh. Whole shillings drop the trailing cents. */
export function BalanceFigure({ balance }: { balance: string }) {
  const whole = payableWholeShillings(balance)
  if (whole) return <Money amount={whole} />
  if (balance === '0.00' || balance === '-0.00') return <Money amount="0" />
  return <Money amount={balance} fractionDigits={2} />
}
