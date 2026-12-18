import { z } from '@hono/zod-openapi'
import {
  AccountNumberSchema,
  BillingPeriodSchema,
  DateSchema,
  GeoPointSchema,
  PhoneSchema,
  RateSchema,
  TimestampSchema,
  UuidSchema,
  VolumeM3Schema,
} from './common'
import {
  AccountStatusSchema,
  ApprovalKindSchema,
  ApprovalStatusSchema,
  BillingRunItemStatusSchema,
  BillingRunStatusSchema,
  CorrectionKindSchema,
  CustomerCategorySchema,
  CustomerStatusSchema,
  DeadLetterActionSchema,
  DeliveryReportStatusSchema,
  InvoiceLineTypeSchema,
  InvoicePaymentStatusSchema,
  InvoiceStatusSchema,
  LateFeeGateSchema,
  LateFeeJobOutcomeSchema,
  LateFeeStatusSchema,
  LedgerEntryTypeSchema,
  MeterStatusSchema,
  NotificationChannelSchema,
  NotificationKindSchema,
  NotificationStatusSchema,
  PaymentIntentDisplaySchema,
  PaymentIntentStatusSchema,
  PaymentMethodSchema,
  PaymentReviewReasonSchema,
  PaymentStatusSchema,
  ReadingExceptionSchema,
  ReadingSourceSchema,
  ReadingStatusSchema,
  ReconciliationSideSchema,
  ReportIdSchema,
  TariffStatusSchema,
} from './enums'
import { LedgerMoneySchema, WholeShillingsSchema } from './money'

// Customers, properties, accounts (spec §4).

export const CustomerSchema = z
  .object({
    id: UuidSchema,
    name: z.string().min(1),
    phone: PhoneSchema,
    email: z.email().nullable(),
    status: CustomerStatusSchema,
  })
  .openapi('Customer')

export const PropertySchema = z
  .object({
    id: UuidSchema,
    address: z.string().min(1),
    lr_number: z.string().nullable(),
    geo: GeoPointSchema.nullable(),
  })
  .openapi('Property')

export const AccountSchema = z
  .object({
    id: UuidSchema,
    account_number: AccountNumberSchema,
    customer_id: UuidSchema,
    property_id: UuidSchema,
    property_address: z.string(),
    status: AccountStatusSchema,
    tariff_category: CustomerCategorySchema,
    opened_on: DateSchema,
    closed_on: DateSchema.nullable(),
    opening_balance_date: DateSchema.nullable(),
  })
  .openapi('Account')

export const MeterSchema = z
  .object({
    id: UuidSchema,
    serial_number: z.string().min(1),
    make: z.string().nullable(),
    model: z.string().nullable(),
    installation_date: DateSchema,
    property_id: UuidSchema,
    dial_digits: z.number().int().min(1).max(12),
    initial_reading_m3: VolumeM3Schema,
    status: MeterStatusSchema,
  })
  .openapi('Meter')

export const AccountDetailSchema = AccountSchema.extend({
  balance: LedgerMoneySchema,
  customer: CustomerSchema,
  property: PropertySchema,
  current_meter: MeterSchema.nullable(),
}).openapi('AccountDetail')

export const CustomerIdentityStatusSchema = z
  .object({
    linked: z.boolean(),
    linked_at: TimestampSchema.nullable(),
    verified_phone: PhoneSchema.nullable(),
  })
  .openapi('CustomerIdentityStatus')

export const MeterSwapSchema = z
  .object({
    id: UuidSchema,
    account_id: UuidSchema,
    old_meter_id: UuidSchema,
    new_meter_id: UuidSchema,
    old_final_reading_m3: VolumeM3Schema,
    new_initial_reading_m3: VolumeM3Schema,
    swap_date: DateSchema,
  })
  .openapi('MeterSwap')

// Readings (spec §4, §8.1).

export const ReadingFlagSchema = z
  .enum(['CLOCK_SKEW', 'GPS_DISTANCE', 'PREVIOUS_MISMATCH', 'PHOTO_PENDING'])
  .openapi('ReadingFlag', {
    description: 'Server flags: device clock > 10 min off, GPS > 50 m from the property, stale device previous, photo pending.',
  })

export const ReadingSchema = z
  .object({
    id: UuidSchema,
    meter_id: UuidSchema,
    reading_value: VolumeM3Schema.nullable().openapi({
      description: 'Null only when exception_code is NO_ACCESS or METER_FAULTY (spec §4). Up to 3 decimals (D5).',
    }),
    reading_date: DateSchema,
    round_date: DateSchema.nullable().openapi({
      description: 'The 25th of the round. Set automatically for the 22nd–28th; otherwise null until the admin assigns it.',
    }),
    consumption_m3: VolumeM3Schema.nullable().openapi({ description: 'Recomputed by the server from its own previous reading.' }),
    status: ReadingStatusSchema,
    source: ReadingSourceSchema,
    exception_code: ReadingExceptionSchema,
    flags: z.array(ReadingFlagSchema),
    client_reading_id: UuidSchema.nullable(),
    captured_at_device: TimestampSchema.nullable(),
    received_at_server: TimestampSchema,
    photo_ref: z.string().nullable(),
  })
  .openapi('Reading')

export const ReaderRouteStopSchema = z
  .object({
    meter_id: UuidSchema,
    serial_number: z.string(),
    dial_digits: z.number().int().min(1).max(12),
    account_number: AccountNumberSchema,
    property_address: z.string(),
    geo: GeoPointSchema.nullable(),
    previous_reading: z
      .object({ value: VolumeM3Schema, reading_date: DateSchema })
      .nullable(),
    last_photo_ref: z.string().nullable(),
  })
  .openapi('ReaderRouteStop')

export const ReaderRouteSchema = z
  .object({
    round_date: DateSchema,
    generated_at: TimestampSchema,
    stops: z.array(ReaderRouteStopSchema),
  })
  .openapi('ReaderRoute')

export const PhotoUploadSchema = z
  .object({
    upload_url: z.url(),
    photo_ref: z.string(),
    expires_at: TimestampSchema,
    max_bytes: z.number().int().positive(),
  })
  .openapi('PhotoUpload')

// Tariffs and settings (spec §4, §7.1).

export const TariffSlabSchema = z
  .object({
    slab_no: z.number().int().min(1),
    upper_m3: VolumeM3Schema.nullable().openapi({ description: 'Cumulative upper limit; null only on the last slab.' }),
    rate_per_m3: RateSchema,
  })
  .openapi('TariffSlab')

export const TariffSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    version: z.number().int().min(1),
    customer_category: CustomerCategorySchema,
    effective_date: DateSchema,
    expiry_date: DateSchema.nullable(),
    source: z.string(),
    fixed_charge: LedgerMoneySchema,
    sewerage_percent: z.string().regex(/^[0-9]+(\.[0-9]{1,2})?$/),
    status: TariffStatusSchema,
    published_by: z.email().nullable(),
    slabs: z.array(TariffSlabSchema),
  })
  .openapi('Tariff')

export const BillingSettingsSchema = z
  .object({
    id: UuidSchema,
    effective_from: DateSchema,
    late_fee_kes: WholeShillingsSchema,
    deposit_kes: WholeShillingsSchema,
    reconnection_fee_kes: WholeShillingsSchema,
    vat_enabled: z.boolean(),
    vat_rate: z.string().regex(/^[0-9]+(\.[0-9]{1,2})?$/).nullable(),
    due_day: z.number().int().min(1).max(28),
    proof_days_before_due: z.number().int().min(0),
    reminder_days: z.array(z.number().int().min(1).max(31)),
    late_fee_day: z.number().int().min(1).max(31),
    late_fee_block_alert_days: z.number().int().min(0),
  })
  .openapi('BillingSettings')

// Billing runs and invoices (spec §4, §7.3).

export const BillingRunSchema = z
  .object({
    id: UuidSchema,
    billing_period: BillingPeriodSchema,
    status: BillingRunStatusSchema,
    initiated_by: z.string(),
    approved_by: z.string().nullable(),
    created_at: TimestampSchema,
    posted_at: TimestampSchema.nullable(),
    dump_override_reason: z.string().nullable(),
    counts: z.object({
      ok: z.number().int().min(0),
      skipped_needs_reading: z.number().int().min(0),
      error: z.number().int().min(0),
    }),
  })
  .openapi('BillingRun')

export const BillingRunItemSchema = z
  .object({
    account_id: UuidSchema,
    account_number: AccountNumberSchema,
    status: BillingRunItemStatusSchema,
    message: z.string().nullable(),
    invoice_id: UuidSchema.nullable(),
  })
  .openapi('BillingRunItem')

export const InvoiceLineSchema = z
  .object({
    id: UuidSchema,
    line_type: InvoiceLineTypeSchema,
    description: z.string(),
    period_label: z.string().nullable().openapi({ description: 'Catch-up slice label, e.g. 25 Oct–25 Nov (spec §7.1).' }),
    quantity: VolumeM3Schema.nullable(),
    unit_rate: RateSchema.nullable(),
    amount_kes: LedgerMoneySchema,
  })
  .openapi('InvoiceLine')

export const InvoiceSummarySchema = z
  .object({
    id: UuidSchema,
    invoice_number: z.string(),
    account_id: UuidSchema,
    account_number: AccountNumberSchema,
    billing_period: BillingPeriodSchema,
    total_amount_kes: WholeShillingsSchema,
    due_date: DateSchema,
    status: InvoiceStatusSchema,
    payment_status: InvoicePaymentStatusSchema,
    posted_at: TimestampSchema.nullable(),
    pdf_available: z.boolean(),
  })
  .openapi('InvoiceSummary')

export const InvoiceSchema = InvoiceSummarySchema.extend({
  period_start: DateSchema,
  period_end: DateSchema,
  usage_m3: VolumeM3Schema,
  proof_cutoff_date: DateSchema,
  tariff_label: z.string().openapi({ example: 'Tariff: GN 2703 (interim, pending approved tariff)' }),
  no_late_fee: z.boolean(),
  amount_allocated: LedgerMoneySchema,
  balance_brought_forward: LedgerMoneySchema.openapi({ description: 'Display only; never posted again (spec §7.2).' }),
  lines: z.array(InvoiceLineSchema),
}).openapi('Invoice')

export const LateFeeSchema = z
  .object({
    id: UuidSchema,
    invoice_id: UuidSchema,
    account_id: UuidSchema,
    amount_kes: LedgerMoneySchema,
    applied_on: DateSchema,
    status: LateFeeStatusSchema,
  })
  .openapi('LateFee')

// Payments, ledger and corrections (spec §4, §5.3, §7.2).

export const PaymentSchema = z
  .object({
    id: UuidSchema,
    account_id: UuidSchema.nullable(),
    amount_kes: WholeShillingsSchema,
    method: PaymentMethodSchema,
    transaction_ref: z.string().nullable(),
    bill_ref: z.string().nullable().openapi({ description: 'Account reference as the payer typed it.' }),
    paid_at: TimestampSchema,
    status: PaymentStatusSchema,
    review_reason: PaymentReviewReasonSchema.nullable(),
    entered_by: z.string().nullable(),
    dismissed_at: TimestampSchema.nullable(),
    dismissed_by: z.string().nullable(),
    dismiss_reason: z.string().nullable(),
  })
  .openapi('Payment')

export const ReceiptSchema = z
  .object({
    payment_id: UuidSchema,
    amount_kes: WholeShillingsSchema,
    method: PaymentMethodSchema,
    transaction_ref: z.string().nullable(),
    paid_at: TimestampSchema,
    status: PaymentStatusSchema,
  })
  .openapi('Receipt')

export const PaymentIntentSchema = z
  .object({
    id: UuidSchema,
    account_id: UuidSchema,
    amount_kes: WholeShillingsSchema,
    status: PaymentIntentStatusSchema,
    display: PaymentIntentDisplaySchema,
    result_code: z.string().nullable(),
    payment_id: UuidSchema.nullable(),
    created_at: TimestampSchema,
    expires_at: TimestampSchema,
  })
  .openapi('PaymentIntent')

export const LedgerEntrySchema = z
  .object({
    id: UuidSchema,
    entry_type: LedgerEntryTypeSchema,
    amount_kes: LedgerMoneySchema,
    reference_type: z.string(),
    reference_id: UuidSchema,
    posted_at: TimestampSchema,
    created_by: z.string().nullable(),
    running_balance: LedgerMoneySchema,
  })
  .openapi('LedgerEntry')

export const PaymentCorrectionSchema = z
  .object({
    id: UuidSchema,
    payment_id: UuidSchema,
    kind: CorrectionKindSchema,
    from_account_id: UuidSchema,
    to_account_id: UuidSchema.nullable(),
    reason: z.string(),
    entered_by: z.string(),
    approved_by: z.string().nullable(),
    approval_status: ApprovalStatusSchema,
    created_at: TimestampSchema,
  })
  .openapi('PaymentCorrection')

export const NoteSchema = z
  .object({
    id: UuidSchema,
    kind: z.enum(['CREDIT_NOTE', 'DEBIT_NOTE']),
    account_id: UuidSchema,
    original_invoice_id: UuidSchema.nullable(),
    late_fee_id: UuidSchema.nullable(),
    reason: z.string(),
    amount_kes: LedgerMoneySchema,
    entered_by: z.string(),
    approved_by: z.string().nullable(),
    approval_status: ApprovalStatusSchema,
    posted_at: TimestampSchema.nullable(),
  })
  .openapi('Note')

export const LateFeeJobRunSchema = z
  .object({
    id: UuidSchema,
    run_at: TimestampSchema,
    as_of_date: DateSchema,
    outcome: LateFeeJobOutcomeSchema,
    blocking_gates: z.array(LateFeeGateSchema),
    fees_applied: z.number().int().min(0),
    run_by: z.string().nullable().openapi({ description: 'Null for the daily cron.' }),
    reason: z.string().nullable(),
  })
  .openapi('LateFeeJobRun')

export const DisconnectionEntrySchema = z
  .object({
    account_id: UuidSchema,
    account_number: AccountNumberSchema,
    customer_name: z.string(),
    invoice_ids: z.array(UuidSchema).min(1),
    oldest_due_date: DateSchema,
    outstanding_kes: LedgerMoneySchema,
    proof: z.enum(['DELIVERED_SMS', 'MANUAL_NOTICE']),
  })
  .openapi('DisconnectionEntry')

// Reconciliation (spec §5.3).

export const StatementImportSchema = z
  .object({
    id: UuidSchema,
    imported_at: TimestampSchema,
    imported_by: z.string(),
    covered_through: DateSchema,
    row_count: z.number().int().min(0),
    difference_count: z.number().int().min(0),
  })
  .openapi('StatementImport')

export const ReconciliationDifferenceSchema = z
  .object({
    side: ReconciliationSideSchema,
    transaction_ref: z.string(),
    amount_kes: WholeShillingsSchema,
    paid_at: TimestampSchema,
    method: z.enum(['PAYBILL', 'STK_PUSH']),
    payment_id: UuidSchema.nullable(),
  })
  .openapi('ReconciliationDifference')

export const ReconciliationSchema = z
  .object({
    statement: StatementImportSchema,
    clean_through: DateSchema.nullable(),
    differences: z.array(ReconciliationDifferenceSchema),
  })
  .openapi('Reconciliation')

// Notifications (spec §4, §5.5).

export const NotificationSchema = z
  .object({
    id: UuidSchema,
    account_id: UuidSchema.nullable(),
    period: BillingPeriodSchema.nullable(),
    kind: NotificationKindSchema,
    channel: NotificationChannelSchema,
    status: NotificationStatusSchema,
    provider_message_id: z.string().nullable(),
    provider_status_code: z.number().int().nullable(),
    dlr_status: DeliveryReportStatusSchema.nullable(),
    dlr_failure_reason: z.string().nullable(),
    delivered_at: TimestampSchema.nullable(),
    cost: z.string().nullable(),
    recorded_by: z.string().nullable(),
    recorded_at: TimestampSchema.nullable(),
    created_at: TimestampSchema,
  })
  .openapi('Notification')

// Dead letters (spec §5.1). Read from R2, never Postgres.

export const DeadLetterSchema = z
  .object({
    key: z.string().openapi({ example: 'dead-letter/mpesa-inbox/2027-01-14/QAB1C2D3E4.json' }),
    queue: z.string(),
    dead_lettered_on: DateSchema,
    size_bytes: z.number().int().min(0),
    handled: z
      .object({
        action: DeadLetterActionSchema,
        by: z.string(),
        at: TimestampSchema,
        reason: z.string().nullable(),
      })
      .nullable(),
  })
  .openapi('DeadLetter')

// Approvals, dashboard, reports, imports.

export const ApprovalSchema = z
  .object({
    id: UuidSchema,
    kind: ApprovalKindSchema,
    subject_id: UuidSchema,
    summary: z.string(),
    requested_by: z.string(),
    requested_at: TimestampSchema,
    status: ApprovalStatusSchema,
    decided_by: z.string().nullable(),
    decided_at: TimestampSchema.nullable(),
  })
  .openapi('Approval')

/** Insert-only audit trail row for Customer 360 (spec §9.3). PII in values is masked. */
export const AuditEntrySchema = z
  .object({
    id: z.string(),
    occurred_at: TimestampSchema,
    actor_kind: z.enum(['STAFF', 'CUSTOMER', 'SYSTEM']),
    actor: z.string().nullable(),
    action: z.string(),
    entity_type: z.string(),
    entity_id: z.string(),
    reason: z.string().nullable(),
  })
  .openapi('AuditEntry')

/** Meter row as shown on Customer 360, with assignment history. */
export const CustomerMeterSchema = MeterSchema.extend({
  account_id: UuidSchema.nullable(),
  from_date: DateSchema.nullable(),
  to_date: DateSchema.nullable(),
}).openapi('CustomerMeter')

export const AccountBalanceSchema = z
  .object({
    account_id: UuidSchema,
    account_number: AccountNumberSchema,
    balance: LedgerMoneySchema,
  })
  .openapi('AccountBalance')

/**
 * Customer 360 aggregate (B3.03). Additive fields beyond the base Customer +
 * accounts / properties / notifications shape.
 */
export const Customer360Schema = CustomerSchema.extend({
  accounts: z.array(AccountSchema),
  properties: z.array(PropertySchema),
  notifications: z.array(NotificationSchema),
  meters: z.array(CustomerMeterSchema),
  recent_readings: z.array(ReadingSchema),
  invoices: z.array(InvoiceSummarySchema),
  payments: z.array(PaymentSchema),
  account_balances: z.array(AccountBalanceSchema),
  audit_entries: z.array(AuditEntrySchema),
}).openapi('Customer360')

export const DashboardSchema = z
  .object({
    late_fee_block: z.object({
      blocked: z.boolean(),
      gates: z.array(LateFeeGateSchema),
      last_run_at: TimestampSchema.nullable(),
      /** Latest late_fee_job_runs.outcome (INV-12 / B2.09). */
      last_outcome: LateFeeJobOutcomeSchema.nullable(),
      /** True when the system owner may force-run past gates (late_fee:force). */
      force_run_available: z.boolean(),
    }),
    stale_receipts: z.array(
      z.object({
        notification_id: UuidSchema,
        payment_id: UuidSchema,
        account_number: AccountNumberSchema,
        created_at: TimestampSchema,
        /** Whole hours since created_at (receipt sweeper >48h list, spec §5.3). */
        age_hours: z.number().int().min(0),
      }),
    ),
    open_dead_letters: z.number().int().min(0),
    undismissed_unmatched: z.number().int().min(0),
    queue_backlog: z.number().int().min(0).nullable(),
    last_heartbeat_at: TimestampSchema.nullable(),
  })
  .openapi('Dashboard')

export const ReportSchema = z
  .object({
    report: ReportIdSchema,
    from: DateSchema.nullable(),
    to: DateSchema.nullable(),
    generated_at: TimestampSchema,
    columns: z.array(z.object({ key: z.string(), label: z.string() })),
    rows: z.array(z.record(z.string(), z.string().nullable())),
  })
  .openapi('Report', {
    description:
      'Five launch reports (B3.02 / spec §2.2). Cell values are strings; money stays a string (never a float).',
  })

export const ImportRowResultSchema = z
  .object({
    row_no: z.number().int().min(1),
    key: z.string().nullable(),
    errors: z.array(z.string()),
    /** Non-blocking notes (B3.04 account import). */
    warnings: z.array(z.string()).optional(),
    /** Normalised field values after validation (B3.04). */
    normalized: z.record(z.string(), z.string().nullable()).optional(),
  })
  .openapi('ImportRowResult')

/** Opening-balance totals for an account import batch (B3.04). */
export const AccountImportTotalsSchema = z
  .object({
    debit_opening_balance_kes: LedgerMoneySchema,
    credit_opening_balance_kes: LedgerMoneySchema,
    net_opening_balance_kes: LedgerMoneySchema,
  })
  .openapi('AccountImportTotals')

export const ImportPreviewSchema = z
  .object({
    import_id: UuidSchema,
    valid_count: z.number().int().min(0),
    error_count: z.number().int().min(0),
    rows: z.array(ImportRowResultSchema),
    expires_at: TimestampSchema,
    /** SHA-256 of the normalised batch payload (B3.04). */
    content_sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional()
      .openapi({ description: 'Deterministic batch hash (hex SHA-256).' }),
    totals: AccountImportTotalsSchema.optional(),
  })
  .openapi('ImportPreview')

export const UsageRowSchema = z
  .object({
    billing_period: BillingPeriodSchema,
    usage_m3: VolumeM3Schema,
    invoice_id: UuidSchema.nullable(),
  })
  .openapi('UsageRow')

export type Customer = z.infer<typeof CustomerSchema>
export type Customer360 = z.infer<typeof Customer360Schema>
export type CustomerMeter = z.infer<typeof CustomerMeterSchema>
export type Property = z.infer<typeof PropertySchema>
export type Account = z.infer<typeof AccountSchema>
export type AccountDetail = z.infer<typeof AccountDetailSchema>
export type Meter = z.infer<typeof MeterSchema>
export type MeterSwap = z.infer<typeof MeterSwapSchema>
export type AuditEntry = z.infer<typeof AuditEntrySchema>
export type Approval = z.infer<typeof ApprovalSchema>
export type Dashboard = z.infer<typeof DashboardSchema>
export type Reading = z.infer<typeof ReadingSchema>
export type ReadingFlag = z.infer<typeof ReadingFlagSchema>
export type ReaderRoute = z.infer<typeof ReaderRouteSchema>
export type ImportPreview = z.infer<typeof ImportPreviewSchema>
export type Tariff = z.infer<typeof TariffSchema>
export type TariffSlab = z.infer<typeof TariffSlabSchema>
export type BillingSettings = z.infer<typeof BillingSettingsSchema>
export type BillingRun = z.infer<typeof BillingRunSchema>
export type Invoice = z.infer<typeof InvoiceSchema>
export type InvoiceSummary = z.infer<typeof InvoiceSummarySchema>
export type Payment = z.infer<typeof PaymentSchema>
export type PaymentIntent = z.infer<typeof PaymentIntentSchema>
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>
export type Notification = z.infer<typeof NotificationSchema>
export type DeadLetter = z.infer<typeof DeadLetterSchema>
export type Report = z.infer<typeof ReportSchema>
export type Note = z.infer<typeof NoteSchema>
export type LateFee = z.infer<typeof LateFeeSchema>
export type PaymentCorrection = z.infer<typeof PaymentCorrectionSchema>
export type LateFeeJobRun = z.infer<typeof LateFeeJobRunSchema>
export type AccountBalance = z.infer<typeof AccountBalanceSchema>
