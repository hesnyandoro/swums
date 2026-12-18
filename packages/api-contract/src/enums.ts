import { z } from '@hono/zod-openapi'

/** MeterReading.status, spec §4. */
export const ReadingStatusSchema = z
  .enum(['PENDING', 'APPROVED', 'REJECTED', 'REREAD_REQUESTED', 'SUPERSEDED'])
  .openapi('ReadingStatus')

/** MeterReading.exception_code, spec §4. PERIOD_LOCKED is an API error, not this enum. */
export const ReadingExceptionSchema = z
  .enum(['NONE', 'ROLLOVER_SUSPECTED', 'NEGATIVE', 'HIGH_CONSUMPTION', 'NO_ACCESS', 'METER_FAULTY', 'DUPLICATE'])
  .openapi('ReadingException')

/** Exceptions the reader may report from the field (spec §8.1); the server sets the rest. */
export const FieldReadingExceptionSchema = z.enum(['NONE', 'NO_ACCESS', 'METER_FAULTY']).openapi('FieldReadingException')

/** MeterReading.source, spec §4. */
export const ReadingSourceSchema = z
  .enum(['FIELD_APP', 'ADMIN_ENTRY', 'IMPORT', 'ESTIMATED', 'IOT'])
  .openapi('ReadingSource')

/** Reader outbox state, spec §8.1. Client-side only; listed so the web app shares the names. */
export const OutboxStateSchema = z
  .enum(['QUEUED', 'SYNCING', 'SYNCED', 'REJECTED', 'CONFLICT'])
  .openapi('OutboxState')

/** Payment.status, spec §4. */
export const PaymentStatusSchema = z.enum(['UNMATCHED', 'CONFIRMED', 'REVERSED']).openapi('PaymentStatus')

/** Payment.method, spec §4. */
export const PaymentMethodSchema = z
  .enum(['PAYBILL', 'TILL', 'STK_PUSH', 'CASH', 'BANK'])
  .openapi('PaymentMethod')

/** Methods an admin enters by hand (spec §5). */
export const ManualPaymentMethodSchema = z.enum(['CASH', 'BANK']).openapi('ManualPaymentMethod')

/** Payment.review_reason values named by the spec (§5.3). */
export const PaymentReviewReasonSchema = z.enum(['INTENT_MISMATCH']).openapi('PaymentReviewReason')

/** PaymentIntent.status, spec §4. */
export const PaymentIntentStatusSchema = z
  .enum(['INITIATED', 'PENDING', 'SUCCESS', 'FAILED', 'CANCELLED', 'EXPIRED'])
  .openapi('PaymentIntentStatus')

/**
 * What the portal shows for an STK intent (spec §5.3): "confirmed" only with
 * a payment_id; SUCCESS without one is "confirming".
 */
export const PaymentIntentDisplaySchema = z
  .enum(['PENDING', 'CONFIRMING', 'CONFIRMED', 'FAILED', 'CANCELLED', 'EXPIRED'])
  .openapi('PaymentIntentDisplay')

/** PaymentCorrection.kind, spec §4. */
export const CorrectionKindSchema = z.enum(['REVERSE', 'REASSIGN']).openapi('CorrectionKind')

/** LedgerEntry.entry_type at launch, spec §4. ADJUSTMENT, DEPOSIT_OFFSET and REFUND are blocked (INV-06). */
export const LedgerEntryTypeSchema = z
  .enum(['OPENING_BALANCE', 'INVOICE', 'LATE_FEE', 'PAYMENT', 'PAYMENT_REVERSAL', 'CREDIT_NOTE', 'DEBIT_NOTE'])
  .openapi('LedgerEntryType')

/** Account.status, spec §4. */
export const AccountStatusSchema = z.enum(['ACTIVE', 'CLOSED']).openapi('AccountStatus')

/** Customer.status. The spec names the field only; ACTIVE/INACTIVE is the v0 reading. */
export const CustomerStatusSchema = z.enum(['ACTIVE', 'INACTIVE']).openapi('CustomerStatus')

/** Meter.status, spec §4. */
export const MeterStatusSchema = z.enum(['INSTALLED', 'FAULTY', 'REMOVED']).openapi('MeterStatus')

/** Tariff.customer_category, spec §4 and §7.1. */
export const CustomerCategorySchema = z
  .enum(['DOMESTIC', 'MULTI_DWELLING', 'COMMERCIAL', 'INSTITUTION'])
  .openapi('CustomerCategory')

/** Tariff.status, spec §4. */
export const TariffStatusSchema = z.enum(['DRAFT', 'PUBLISHED', 'RETIRED']).openapi('TariffStatus')

/** BillingRun.status, spec §4 and §7.3. */
export const BillingRunStatusSchema = z
  .enum(['DRAFT', 'CALCULATING', 'CALCULATED', 'APPROVED', 'POSTED', 'DISPATCHED', 'FAILED', 'CANCELLED'])
  .openapi('BillingRunStatus')

/** BillingRunItem.status, spec §4. */
export const BillingRunItemStatusSchema = z
  .enum(['OK', 'SKIPPED_NEEDS_READING', 'ERROR'])
  .openapi('BillingRunItemStatus')

/** Invoice.status, spec §4. */
export const InvoiceStatusSchema = z.enum(['DRAFT', 'POSTED', 'CANCELLED']).openapi('InvoiceStatus')

/** Derived invoice payment status, spec §4 (not stored). */
export const InvoicePaymentStatusSchema = z.enum(['UNPAID', 'PARTIAL', 'PAID']).openapi('InvoicePaymentStatus')

/** InvoiceLine.line_type, spec §4. ADJUSTMENT is unused at launch. */
export const InvoiceLineTypeSchema = z
  .enum(['WATER', 'FIXED_CHARGE', 'SEWERAGE', 'VAT', 'ADJUSTMENT', 'ROUNDING'])
  .openapi('InvoiceLineType')

/** LateFee.status, spec §4. */
export const LateFeeStatusSchema = z.enum(['OPEN', 'WAIVED']).openapi('LateFeeStatus')

/** Notification.kind, spec §4. */
export const NotificationKindSchema = z
  .enum(['BILL', 'REMINDER_12', 'REMINDER_15', 'RECEIPT', 'LATE_FEE_NOTICE', 'SIGNIN_OTP', 'SIGNED_LINK'])
  .openapi('NotificationKind')

/** Notification.channel. SMS at launch, MANUAL for notices recorded by staff (spec §4, §7.2). */
export const NotificationChannelSchema = z.enum(['SMS', 'MANUAL']).openapi('NotificationChannel')

/** Notification.status, spec §4. */
export const NotificationStatusSchema = z
  .enum(['PENDING', 'SENDING', 'SENT', 'FAILED'])
  .openapi('NotificationStatus')

/** Africa's Talking delivery report status, spec §4 and §5.5. DELIVERED means Success. */
export const DeliveryReportStatusSchema = z
  .enum(['Sent', 'Submitted', 'Buffered', 'Rejected', 'Success', 'Failed', 'AbsentSubscriber', 'Expired'])
  .openapi('DeliveryReportStatus')

/** Kinds a bulk MANUAL notice can stand in for (spec §4: bill and reminder proof). */
export const ManualNoticeKindSchema = z.enum(['BILL', 'REMINDER_12', 'REMINDER_15']).openapi('ManualNoticeKind')

/** Reading review actions (spec §3 Sarah, §8.1). */
export const ReadingReviewActionSchema = z
  .enum(['APPROVE', 'REJECT', 'REQUEST_REREAD'])
  .openapi('ReadingReviewAction')

/** Dead-letter handled marker action (spec §5.1). */
export const DeadLetterActionSchema = z.enum(['REPLAYED', 'DISMISSED']).openapi('DeadLetterAction')

/** Late-fee job outcome written to the job log (spec §5.1). */
export const LateFeeJobOutcomeSchema = z.enum(['APPLIED', 'SKIPPED', 'FORCED']).openapi('LateFeeJobOutcome')

/** Late-fee safe-to-run gates (spec §5.1 (a), (b), (c)). */
export const LateFeeGateSchema = z
  .enum(['QUEUE_BACKLOG', 'OPEN_DEAD_LETTERS', 'UNDISMISSED_UNMATCHED', 'STATEMENT_NOT_COVERED', 'RECONCILIATION_DIFFERENCE'])
  .openapi('LateFeeGate')

/** The five launch reports (spec §2.2). Columns are pending the report definitions (build plan D11). */
export const ReportIdSchema = z
  .enum(['collections-by-day', 'aged-debtors', 'unmatched-payments', 'consumption-by-meter', 'revenue-vs-collection'])
  .openapi('ReportId')

/**
 * Cloudflare Access staff roles (spec §2.2, §9.1; staff_users.role).
 * Permission matrix for these roles is B1.10.
 */
export const StaffRoleSchema = z
  .enum(['ADMIN', 'BILLING_CLERK', 'SUPPORT', 'MANAGER', 'READER'])
  .openapi('StaffRole')

/** Approval kinds needing a second approver when more than one admin exists (spec §9.2). */
export const ApprovalKindSchema = z
  .enum(['CREDIT_NOTE', 'DEBIT_NOTE', 'PAYMENT_CORRECTION', 'TARIFF_PUBLISH', 'BILLING_RUN'])
  .openapi('ApprovalKind')

export const ApprovalStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED']).openapi('ApprovalStatus')

/** Data-rights requests (spec §9.4): access, correction and deletion (anonymised where retention applies). */
export const DataRightsKindSchema = z.enum(['ACCESS', 'CORRECTION', 'DELETION']).openapi('DataRightsKind')

/** Reconciliation difference side (spec §5.3 / INV-13). */
export const ReconciliationSideSchema = z
  .enum(['STATEMENT_ONLY', 'PAYMENT_ONLY', 'AMOUNT_MISMATCH'])
  .openapi('ReconciliationSide')

export type ReadingStatus = z.infer<typeof ReadingStatusSchema>
export type ReadingException = z.infer<typeof ReadingExceptionSchema>
export type ReadingSource = z.infer<typeof ReadingSourceSchema>
export type OutboxState = z.infer<typeof OutboxStateSchema>
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>
export type PaymentIntentStatus = z.infer<typeof PaymentIntentStatusSchema>
export type PaymentIntentDisplay = z.infer<typeof PaymentIntentDisplaySchema>
export type LedgerEntryType = z.infer<typeof LedgerEntryTypeSchema>
export type BillingRunStatus = z.infer<typeof BillingRunStatusSchema>
export type InvoicePaymentStatus = z.infer<typeof InvoicePaymentStatusSchema>
export type NotificationKind = z.infer<typeof NotificationKindSchema>
export type NotificationStatus = z.infer<typeof NotificationStatusSchema>
export type NotificationChannel = z.infer<typeof NotificationChannelSchema>
export type ManualNoticeKind = z.infer<typeof ManualNoticeKindSchema>
export type DeliveryReportStatus = z.infer<typeof DeliveryReportStatusSchema>
export type ReportId = z.infer<typeof ReportIdSchema>
export type StaffRole = z.infer<typeof StaffRoleSchema>
export type LateFeeGate = z.infer<typeof LateFeeGateSchema>
export type LateFeeJobOutcome = z.infer<typeof LateFeeJobOutcomeSchema>
export type LateFeeStatus = z.infer<typeof LateFeeStatusSchema>
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>
export type ApprovalKind = z.infer<typeof ApprovalKindSchema>
export type DataRightsKind = z.infer<typeof DataRightsKindSchema>
