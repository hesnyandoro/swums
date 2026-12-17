import { z } from '@hono/zod-openapi'

/**
 * Whole shillings for invoices and payments. Digits only: a float cannot pass.
 * Spec §4 rounds the invoice total half-up to a whole shilling.
 */
export const WholeShillingsSchema = z.string().regex(/^[0-9]+$/)

/**
 * Admin ledger views keep two decimal places. Still a string, never a number.
 */
export const LedgerMoneySchema = z.string().regex(/^-?[0-9]+\.[0-9]{2}$/)

export type WholeShillings = z.infer<typeof WholeShillingsSchema>
export type MoneyString = z.infer<typeof LedgerMoneySchema>
