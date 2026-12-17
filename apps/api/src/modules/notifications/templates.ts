/**
 * Minimal SMS templates for B2.02 outbox dispatch + B2.07 reminders + B2.08 bill link.
 * Full catalog copy lands with the 23 Dec SMS content spec; bodies stay English-only
 * placeholders so CI never embeds real resident data.
 */

import type { NotificationKind } from '@swums/api-contract'

export type TemplateContext = {
  accountNumber?: string | null
  period?: string | null
  amountKes?: string | null
  dueDate?: string | null
  paybillHint?: string | null
  /** Absolute signed bill URL (B2.08). Prefer renderBillReadySms when set. */
  signedLinkUrl?: string | null
}

/** "Bill ready" SMS with the §9.1 signed-link fallback URL. */
export function renderBillReadySms(ctx: {
  accountNumber?: string | null
  period?: string | null
  signedLinkUrl: string
}): string {
  const account = ctx.accountNumber?.trim() || 'your account'
  const period = ctx.period?.trim()
  const link = ctx.signedLinkUrl.trim()
  return period
    ? `SWUMS: Bill for ${account} (${period}) is ready. View/pay: ${link}`
    : `SWUMS: Bill for ${account} is ready. View/pay: ${link}`
}

export function renderSmsBody(kind: NotificationKind | string, ctx: TemplateContext = {}): string {
  const account = ctx.accountNumber?.trim() || 'your account'
  const period = ctx.period?.trim() || ''
  const amount = ctx.amountKes?.trim() || ''
  const due = ctx.dueDate?.trim() || 'the due date'
  const payHint = ctx.paybillHint?.trim() || `Paybill A/c ${account}`

  switch (kind) {
    case 'BILL':
      if (ctx.signedLinkUrl?.trim()) {
        return renderBillReadySms({
          accountNumber: ctx.accountNumber,
          period: ctx.period,
          signedLinkUrl: ctx.signedLinkUrl,
        })
      }
      return period
        ? `SWUMS: Bill for ${account} (${period}) is ready. Pay via Paybill or open your portal link.`
        : `SWUMS: Bill for ${account} is ready. Pay via Paybill or open your portal link.`
    case 'REMINDER_12':
      if (amount && period) {
        return `SWUMS: Reminder — ${account} owes KSh ${amount} for ${period}, due ${due}. ${payHint}.`
      }
      return `SWUMS: Reminder — bill for ${account} is due soon. Pay to avoid a late fee.`
    case 'REMINDER_15':
      if (amount && period) {
        return `SWUMS: Reminder — ${account} owes KSh ${amount} for ${period}, due today. ${payHint}.`
      }
      return `SWUMS: Reminder — bill for ${account} is due today. Pay to avoid a late fee.`
    case 'RECEIPT':
      return ctx.amountKes
        ? `SWUMS: Payment of KSh ${ctx.amountKes} for ${account} received. Thank you.`
        : `SWUMS: Payment for ${account} received. Thank you.`
    case 'LATE_FEE_NOTICE':
      return `SWUMS: A late fee was applied to ${account}. Check your portal for details.`
    case 'SIGNIN_OTP':
      return `SWUMS: Your sign-in code is ready. It expires shortly.`
    case 'SIGNED_LINK':
      return ctx.signedLinkUrl?.trim()
        ? `SWUMS: Your bill link for ${account} is ready: ${ctx.signedLinkUrl.trim()}`
        : `SWUMS: Your bill link for ${account} is ready. Open it to view your balance.`
    default:
      return `SWUMS: Notice for ${account}.`
  }
}
