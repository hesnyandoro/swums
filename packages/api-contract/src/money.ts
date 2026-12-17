import { z } from '@hono/zod-openapi'

/**
 * Whole shillings for invoices and payments. Digits only: a float cannot pass.
 * Spec §4 rounds the invoice total half-up to a whole shilling, and C2B
 * payments are whole shillings.
 */
export const WholeShillingsSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .openapi('WholeShillings', {
    description: 'KES, whole shillings, as a string. Never a JSON number.',
    example: '3370',
  })

/**
 * Admin ledger views, balances, invoice lines and allocations keep two decimal
 * places (NUMERIC(14,2)). Negative is a credit to the customer. Still a string,
 * never a number.
 */
export const LedgerMoneySchema = z
  .string()
  .regex(/^-?(0|[1-9][0-9]*)\.[0-9]{2}$/)
  .openapi('LedgerMoney', {
    description: 'KES with 2 decimals, as a string. Positive means the customer owes more.',
    example: '-720.00',
  })

export type WholeShillings = z.infer<typeof WholeShillingsSchema>
export type MoneyString = z.infer<typeof LedgerMoneySchema>
