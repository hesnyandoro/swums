import { createRoute, z } from '@hono/zod-openapi'
import {
  AccountNumberSchema,
  BillingPeriodSchema,
  BooleanQuerySchema,
  DateRangeQuerySchema,
  DateSchema,
  KenyaMsisdnInputSchema,
  PhoneSchema,
  PageQuerySchema,
  ReasonSchema,
  TimestampSchema,
  UuidSchema,
  VolumeM3Schema,
  pageOf,
} from '../common'
import {
  ApprovalStatusSchema,
  CorrectionKindSchema,
  CustomerCategorySchema,
  DataRightsKindSchema,
  ManualNoticeKindSchema,
  ManualPaymentMethodSchema,
  PaymentMethodSchema,
  PaymentStatusSchema,
  ReadingReviewActionSchema,
  ReportIdSchema,
  StaffRoleSchema,
} from '../enums'
import {
  accountExample,
  customerExample,
  ids,
  invoiceExample,
  invoiceSummaryExample,
  meterExample,
  notificationExample,
  ownerEmail,
  paymentExample,
  readingExample,
  staffEmail,
  tariffExample,
  unmatchedPaymentExample,
} from '../examples'
import { LedgerMoneySchema, WholeShillingsSchema } from '../money'
import {
  AccountDetailSchema,
  AccountSchema,
  ApprovalSchema,
  BillingRunItemSchema,
  BillingRunSchema,
  BillingSettingsSchema,
  Customer360Schema,
  CustomerSchema,
  DashboardSchema,
  DeadLetterSchema,
  DisconnectionEntrySchema,
  ImportPreviewSchema,
  InvoiceSchema,
  LateFeeJobRunSchema,
  LateFeeSchema,
  LedgerEntrySchema,
  MeterSchema,
  MeterSwapSchema,
  NoteSchema,
  NotificationSchema,
  PaymentCorrectionSchema,
  PaymentSchema,
  ReadingSchema,
  ReconciliationSchema,
  ReportSchema,
  StatementImportSchema,
  TariffSchema,
} from '../resources'
import { conflict, csv, json, jsonBody, notFound, responses, security, staffErrors } from '../responses'

const tags = ['admin']

const IdParams = z.object({ id: UuidSchema })
const AccountParams = z.object({ accountId: UuidSchema })

const billingRunExample = {
  id: ids.billingRun,
  billing_period: '2026-12',
  status: 'CALCULATED' as const,
  initiated_by: staffEmail,
  approved_by: null,
  created_at: '2027-01-01T06:00:00+03:00',
  posted_at: null,
  dump_override_reason: null,
  counts: { ok: 48, skipped_needs_reading: 2, error: 0 },
}

const settingsExample = {
  id: ids.settings,
  effective_from: '2026-12-01',
  late_fee_kes: '150',
  deposit_kes: '0',
  reconnection_fee_kes: '0',
  vat_enabled: false,
  vat_rate: null,
  due_day: 15,
  proof_days_before_due: 3,
  reminder_days: [12, 15],
  late_fee_day: 16,
  late_fee_block_alert_days: 4,
}

const dashboardExample = {
  late_fee_block: {
    blocked: false,
    gates: [],
    last_run_at: '2027-01-16T09:00:00+03:00',
    last_outcome: 'APPLIED' as const,
    force_run_available: true,
  },
  stale_receipts: [],
  open_dead_letters: 0,
  undismissed_unmatched: 1,
  queue_backlog: 0,
  last_heartbeat_at: '2027-01-14T12:00:00+03:00',
}

const accountDetailExample = {
  ...accountExample,
  balance: '3370.00',
  customer: customerExample,
  property: {
    id: ids.property,
    address: 'House H12, Example Estate, Syokimau',
    lr_number: null,
    geo: { lat: -1.36, lng: 36.93 },
  },
  current_meter: meterExample,
}

const customer360Example = {
  ...customerExample,
  accounts: [accountExample],
  properties: [accountDetailExample.property],
  notifications: [notificationExample],
  meters: [{ ...meterExample, account_id: ids.account, from_date: '2026-11-10', to_date: null }],
  recent_readings: [readingExample],
  invoices: [invoiceSummaryExample],
  payments: [paymentExample],
  account_balances: [{ account_id: ids.account, account_number: 'H12', balance: '3370.00' }],
  audit_entries: [
    {
      id: '1',
      occurred_at: '2027-01-14T11:00:00+03:00',
      actor_kind: 'STAFF' as const,
      actor: staffEmail,
      action: 'customer.update',
      entity_type: 'customer',
      entity_id: ids.customer,
      reason: null,
    },
  ],
}

const statementExample = {
  id: ids.statement,
  imported_at: '2027-01-16T08:00:00+03:00',
  imported_by: staffEmail,
  covered_through: '2027-01-15',
  row_count: 12,
  difference_count: 0,
}

const deadLetterExample = {
  key: 'dead-letter/mpesa-inbox/2027-01-14/QAB1C2D3E4.json',
  queue: 'mpesa-inbox',
  dead_lettered_on: '2027-01-14',
  size_bytes: 1024,
  handled: null,
}

const lateFeeExample = {
  id: ids.lateFee,
  invoice_id: ids.invoice,
  account_id: ids.account,
  amount_kes: '150.00',
  applied_on: '2027-01-16',
  status: 'OPEN' as const,
}

const noteExample = {
  id: ids.note,
  kind: 'CREDIT_NOTE' as const,
  account_id: ids.account,
  original_invoice_id: ids.invoice,
  late_fee_id: null,
  reason: 'Billing error on sample invoice',
  amount_kes: '100.00',
  entered_by: staffEmail,
  approved_by: null,
  approval_status: 'PENDING' as const,
  posted_at: null,
}

const correctionExample = {
  id: ids.correction,
  payment_id: ids.payment,
  kind: 'REASSIGN' as const,
  from_account_id: ids.account,
  to_account_id: ids.account2,
  reason: 'Wrong account number typed by payer',
  entered_by: staffEmail,
  approved_by: null,
  approval_status: 'PENDING' as const,
  created_at: '2027-01-14T11:00:00+03:00',
}

const approvalExample = {
  id: ids.approval,
  kind: 'CREDIT_NOTE' as const,
  subject_id: ids.note,
  summary: 'Credit note KSh 100.00 on H12',
  requested_by: staffEmail,
  requested_at: '2027-01-14T11:00:00+03:00',
  status: 'PENDING' as const,
  decided_by: null,
  decided_at: null,
}

const reportExample = {
  report: 'collections-by-day' as const,
  from: '2027-01-01',
  to: '2027-01-14',
  generated_at: '2027-01-14T12:00:00+03:00',
  columns: [
    { key: 'day', label: 'Day' },
    { key: 'channel', label: 'Channel' },
    { key: 'payment_count', label: 'Count' },
    { key: 'total_kes', label: 'Collected (KES)' },
  ],
  rows: [{ day: '2027-01-14', channel: 'PAYBILL', payment_count: '2', total_kes: '3370' }],
}

/** Shared filters for the five launch reports (B3.02). Unused filters are ignored per report. */
export const ReportQuerySchema = DateRangeQuerySchema.extend({
  method: PaymentMethodSchema.optional().openapi({
    description: 'Payment channel filter (collections / unmatched). PAYBILL, STK_PUSH, CASH, BANK, TILL.',
  }),
  status: PaymentStatusSchema.optional().openapi({
    description: 'Payment status filter for unmatched-payments (UNMATCHED includes INTENT_MISMATCH).',
  }),
  tab: z.enum(['all', 'disconnection']).optional().openapi({
    description: 'aged-debtors: disconnection = only §7.2-eligible accounts.',
  }),
  disconnection_eligible: BooleanQuerySchema.optional().openapi({
    description: 'aged-debtors: when true, same as tab=disconnection.',
  }),
  period: BillingPeriodSchema.optional().openapi({
    description: 'Single billing period YYYY-MM (consumption / revenue).',
  }),
  from_period: BillingPeriodSchema.optional().openapi({
    description: 'Inclusive start billing period YYYY-MM.',
  }),
  to_period: BillingPeriodSchema.optional().openapi({
    description: 'Inclusive end billing period YYYY-MM.',
  }),
  account_number: AccountNumberSchema.optional(),
  meter_serial: z.string().trim().min(1).max(64).optional(),
  customer_category: CustomerCategorySchema.optional(),
}).openapi('ReportQuery')

const importPreviewExample = {
  import_id: ids.accountImport,
  valid_count: 48,
  error_count: 2,
  rows: [
    {
      row_no: 1,
      key: 'H12',
      errors: [],
      warnings: [],
      normalized: {
        account_number: 'H12',
        customer_name: 'Test Resident A',
        phone: '+254700000001',
        email: null,
        address: 'House H12',
        tariff_category: 'DOMESTIC',
        opening_balance_date: '2026-11-10',
        opening_reading_m3: '1200.000',
        opening_balance_kes: '0.00',
        meter_serial: 'TEST-MTR-0001',
        dial_digits: '5',
      },
    },
    { row_no: 2, key: null, errors: ['account_number is required'] },
  ],
  expires_at: '2027-01-14T13:00:00+03:00',
  content_sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  totals: {
    debit_opening_balance_kes: '1500.00',
    credit_opening_balance_kes: '-200.00',
    net_opening_balance_kes: '1300.00',
  },
}

const ACCOUNT_IMPORT_TEMPLATE =
  'account_number,customer_name,phone,email,address,tariff_category,opening_balance_date,opening_reading_m3,opening_balance_kes,meter_serial,dial_digits,meter_make,meter_model,installation_date\n'

const AccountImportRowInputSchema = z
  .object({
    account_number: AccountNumberSchema,
    customer_name: z.string().min(1),
    phone: KenyaMsisdnInputSchema,
    email: z.email().optional().nullable(),
    address: z.string().min(1),
    tariff_category: CustomerCategorySchema.optional(),
    opening_balance_date: DateSchema,
    opening_reading_m3: VolumeM3Schema,
    opening_balance_kes: z.string().min(1),
    meter_serial: z.string().min(1),
    dial_digits: z.number().int().min(1).max(9),
    meter_make: z.string().min(1).optional().nullable(),
    meter_model: z.string().min(1).optional().nullable(),
    installation_date: DateSchema.optional().nullable(),
  })
  .openapi('AccountImportRowInput')

const AccountImportBodySchema = z
  .object({
    csv: z.string().min(1).optional(),
    rows: z.array(AccountImportRowInputSchema).min(1).optional(),
  })
  .refine((body) => Boolean(body.csv) !== Boolean(body.rows), {
    message: 'Provide exactly one of csv or rows',
  })
  .openapi('AccountImportBody')

const ConfirmAccountImportBodySchema = z
  .object({
    import_id: UuidSchema,
    csv: z.string().min(1).optional(),
    rows: z.array(AccountImportRowInputSchema).min(1).optional(),
    content_sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .refine((body) => Boolean(body.csv) !== Boolean(body.rows), {
    message: 'Provide exactly one of csv or rows',
  })
  .openapi('ConfirmAccountImportBody')

const AccountImportResultSchema = z
  .object({
    imported: z.number().int().min(0),
    import_id: UuidSchema,
    content_sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    net_opening_balance_kes: LedgerMoneySchema.optional(),
  })
  .openapi('AccountImportResult')

const swapExample = {
  id: ids.swap,
  account_id: ids.account,
  old_meter_id: ids.meter,
  new_meter_id: ids.meter2,
  old_final_reading_m3: '1500.000',
  new_initial_reading_m3: '0.000',
  swap_date: '2026-12-10',
}

const ledgerExample = {
  id: ids.ledgerEntry,
  entry_type: 'INVOICE' as const,
  amount_kes: '3370.00',
  reference_type: 'INVOICE',
  reference_id: ids.invoice,
  posted_at: '2027-01-01T10:00:00+03:00',
  created_by: staffEmail,
  running_balance: '3370.00',
}

const disconnectionExample = {
  account_id: ids.account,
  account_number: 'H12',
  customer_name: customerExample.name,
  invoice_ids: [ids.invoice],
  oldest_due_date: '2027-01-15',
  outstanding_kes: '3370.00',
  proof: 'DELIVERED_SMS' as const,
}

const lateFeeJobExample = {
  id: ids.lateFeeJob,
  run_at: '2027-01-16T09:00:00+03:00',
  as_of_date: '2027-01-15',
  outcome: 'APPLIED' as const,
  blocking_gates: [],
  fees_applied: 3,
  run_by: null,
  reason: null,
}

// --- Me / dashboard ---

export const getAdminMeRoute = createRoute({
  method: 'get',
  path: '/admin/me',
  operationId: 'getAdminMe',
  summary: 'The staff principal for the Access session.',
  tags,
  'x-swums-owner': 'B1.10',
  security: security.staff,
  responses: responses(
    {
      200: json(
        z.object({ kind: z.literal('staff'), email: z.email(), role: StaffRoleSchema }).openapi('AdminMe'),
        'Staff principal.',
        { kind: 'staff', email: staffEmail, role: 'ADMIN' },
      ),
    },
    staffErrors,
  ),
})

export const getAdminDashboardRoute = createRoute({
  method: 'get',
  path: '/admin/dashboard',
  operationId: 'getAdminDashboard',
  summary: 'Receipts older than 48 hours, late-fee block state, open dead letters and unmatched counts (spec §12).',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  responses: responses({ 200: json(DashboardSchema, 'Dashboard lists.', dashboardExample) }, staffErrors),
})

// --- Customers / accounts / meters ---

export const listCustomersRoute = createRoute({
  method: 'get',
  path: '/admin/customers',
  operationId: 'listCustomers',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: { query: PageQuerySchema.extend({ q: z.string().optional() }) },
  responses: responses(
    { 200: json(pageOf(CustomerSchema, 'CustomerPage'), 'Customers.', { items: [customerExample], next_cursor: null }) },
    staffErrors,
  ),
})

export const getCustomerRoute = createRoute({
  method: 'get',
  path: '/admin/customers/{id}',
  operationId: 'getCustomer',
  summary: 'Customer 360: profile, accounts, meters, readings, balance, invoices, payments, notices and audit.',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: { params: IdParams },
  responses: responses(
    { 200: json(Customer360Schema, 'Customer 360.', customer360Example) },
    notFound,
    staffErrors,
  ),
})

export const createCustomerRoute = createRoute({
  method: 'post',
  path: '/admin/customers',
  operationId: 'createCustomer',
  summary: 'Create a customer record (admin-entered; phones gate resident sign-up).',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    body: jsonBody(
      z
        .object({
          name: z.string().min(1),
          phone: z.union([PhoneSchema, z.null()]).optional(),
          email: z.email().nullable().optional(),
          status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
        })
        .openapi('CreateCustomerBody'),
      { name: 'Test Resident B', phone: '+254700000002', email: null },
    ),
  },
  responses: responses(
    { 201: json(CustomerSchema, 'Created.', { ...customerExample, id: ids.customer2, name: 'Test Resident B', phone: '+254700000002', email: null }) },
    conflict('Phone or e-mail already in use.'),
    staffErrors,
  ),
})

export const updateCustomerRoute = createRoute({
  method: 'patch',
  path: '/admin/customers/{id}',
  operationId: 'updateCustomer',
  summary: 'Update customer profile fields (audited).',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(
      z
        .object({
          name: z.string().min(1).optional(),
          phone: z.union([PhoneSchema, z.null()]).optional(),
          email: z.email().nullable().optional(),
          status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
        })
        .openapi('UpdateCustomerBody'),
      { name: 'Test Resident A (updated)' },
    ),
  },
  responses: responses(
    { 200: json(CustomerSchema, 'Updated.', { ...customerExample, name: 'Test Resident A (updated)' }) },
    notFound,
    staffErrors,
  ),
})

export const createCustomerDataRightsRoute = createRoute({
  method: 'post',
  path: '/admin/customers/{id}/data-rights',
  operationId: 'createCustomerDataRights',
  summary: 'Access, correction or deletion (anonymise where retention applies) (spec §9.4).',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(
      z
        .object({
          kind: DataRightsKindSchema,
          reason: ReasonSchema,
          correction: z.record(z.string(), z.string()).optional(),
        })
        .openapi('DataRightsBody'),
      { kind: 'ACCESS', reason: 'Resident request recorded at the office' },
    ),
  },
  responses: responses(
    {
      202: json(
        z
          .object({
            request_id: UuidSchema,
            kind: DataRightsKindSchema,
            /** Present for ACCESS: structured personal-data bundle (Kenya DPA §9.4). */
            export: z.record(z.string(), z.unknown()).optional(),
          })
          .openapi('DataRightsAccepted'),
        'Accepted.',
        { request_id: 'f8000000-0000-4000-8000-000000000001', kind: 'ACCESS' },
      ),
    },
    notFound,
    staffErrors,
  ),
})

export const listAccountsRoute = createRoute({
  method: 'get',
  path: '/admin/accounts',
  operationId: 'listAccounts',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    query: PageQuerySchema.extend({
      status: z.enum(['ACTIVE', 'CLOSED']).optional(),
      q: z.string().optional(),
    }),
  },
  responses: responses(
    { 200: json(pageOf(AccountSchema, 'AccountPage'), 'Accounts.', { items: [accountExample], next_cursor: null }) },
    staffErrors,
  ),
})

export const createAccountRoute = createRoute({
  method: 'post',
  path: '/admin/accounts',
  operationId: 'createAccount',
  summary: 'Create an account on an existing or new property.',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    body: jsonBody(
      z
        .object({
          account_number: z.string().min(1).max(20),
          customer_id: UuidSchema,
          property_id: UuidSchema.optional(),
          property: z
            .object({
              address: z.string().min(1),
              lr_number: z.string().nullable().optional(),
              geo: z.object({ lat: z.number(), lng: z.number() }).nullable().optional(),
            })
            .optional(),
          tariff_category: z.enum(['DOMESTIC', 'MULTI_DWELLING', 'COMMERCIAL', 'INSTITUTION']).optional(),
          opened_on: DateSchema,
          opening_balance_date: DateSchema.nullable().optional(),
        })
        .openapi('CreateAccountBody'),
      {
        account_number: 'H13',
        customer_id: ids.customer,
        property: { address: 'House H13, Example Estate, Syokimau', lr_number: null, geo: null },
        tariff_category: 'DOMESTIC',
        opened_on: '2026-11-10',
        opening_balance_date: '2026-11-10',
      },
    ),
  },
  responses: responses(
    { 201: json(AccountDetailSchema, 'Created.', accountDetailExample) },
    notFound,
    conflict('Account number already exists.'),
    staffErrors,
  ),
})

export const getAccountRoute = createRoute({
  method: 'get',
  path: '/admin/accounts/{accountId}',
  operationId: 'getAccount',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: { params: AccountParams },
  responses: responses(
    { 200: json(AccountDetailSchema, 'Account detail.', accountDetailExample) },
    notFound,
    staffErrors,
  ),
})

export const listAccountLedgerRoute = createRoute({
  method: 'get',
  path: '/admin/accounts/{accountId}/ledger',
  operationId: 'listAccountLedger',
  summary: 'Admin ledger view: amounts keep two decimals (spec §4).',
  tags,
  'x-swums-owner': 'B1.11',
  security: security.staff,
  request: { params: AccountParams, query: PageQuerySchema },
  responses: responses(
    {
      200: json(pageOf(LedgerEntrySchema, 'LedgerEntryPage'), 'Ledger.', {
        items: [ledgerExample],
        next_cursor: null,
      }),
    },
    notFound,
    staffErrors,
  ),
})

export const listMetersRoute = createRoute({
  method: 'get',
  path: '/admin/meters',
  operationId: 'listMeters',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: { query: PageQuerySchema.extend({ status: z.enum(['INSTALLED', 'FAULTY', 'REMOVED']).optional() }) },
  responses: responses(
    { 200: json(pageOf(MeterSchema, 'MeterPage'), 'Meters.', { items: [meterExample], next_cursor: null }) },
    staffErrors,
  ),
})

export const createMeterRoute = createRoute({
  method: 'post',
  path: '/admin/meters',
  operationId: 'createMeter',
  summary: 'Register a meter (INSTALLED) on a property.',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    body: jsonBody(
      z
        .object({
          serial_number: z.string().min(1),
          make: z.string().nullable().optional(),
          model: z.string().nullable().optional(),
          installation_date: DateSchema,
          property_id: UuidSchema,
          dial_digits: z.number().int().min(1).max(9),
          initial_reading_m3: VolumeM3Schema,
        })
        .openapi('CreateMeterBody'),
      {
        serial_number: 'SYN-MTR-0002',
        make: 'Example',
        model: 'M100',
        installation_date: '2026-12-10',
        property_id: ids.property,
        dial_digits: 5,
        initial_reading_m3: '0.000',
      },
    ),
  },
  responses: responses(
    { 201: json(MeterSchema, 'Created.', { ...meterExample, id: ids.meter2, serial_number: 'SYN-MTR-0002' }) },
    notFound,
    conflict('Serial number already exists.'),
    staffErrors,
  ),
})

export const assignMeterRoute = createRoute({
  method: 'post',
  path: '/admin/accounts/{accountId}/meters/assign',
  operationId: 'assignMeter',
  summary: 'Open a meter assignment on an account (no prior open assignment).',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    params: AccountParams,
    body: jsonBody(
      z
        .object({
          meter_id: UuidSchema,
          from_date: DateSchema,
        })
        .openapi('AssignMeterBody'),
      { meter_id: ids.meter, from_date: '2026-11-10' },
    ),
  },
  responses: responses(
    {
      201: json(
        z
          .object({
            id: UuidSchema,
            account_id: UuidSchema,
            meter_id: UuidSchema,
            from_date: DateSchema,
            to_date: DateSchema.nullable(),
          })
          .openapi('MeterAssignment'),
        'Assigned.',
        {
          id: 'f9000000-0000-4000-8000-000000000001',
          account_id: ids.account,
          meter_id: ids.meter,
          from_date: '2026-11-10',
          to_date: null,
        },
      ),
    },
    notFound,
    conflict('Account or meter already has an open assignment.'),
    staffErrors,
  ),
})

export const createMeterSwapRoute = createRoute({
  method: 'post',
  path: '/admin/accounts/{accountId}/meter-swaps',
  operationId: 'createMeterSwap',
  summary: 'Record old final and new initial readings (spec §4, §8.1).',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    params: AccountParams,
    body: jsonBody(
      z
        .object({
          old_meter_id: UuidSchema,
          new_meter_id: UuidSchema,
          old_final_reading_m3: VolumeM3Schema,
          new_initial_reading_m3: VolumeM3Schema,
          swap_date: DateSchema,
        })
        .openapi('MeterSwapBody'),
      {
        old_meter_id: ids.meter,
        new_meter_id: ids.meter2,
        old_final_reading_m3: '1500.000',
        new_initial_reading_m3: '0.000',
        swap_date: '2026-12-10',
      },
    ),
  },
  responses: responses(
    { 201: json(MeterSwapSchema, 'Swap recorded.', swapExample) },
    notFound,
    staffErrors,
  ),
})

// --- Readings ---

export const listAdminReadingsRoute = createRoute({
  method: 'get',
  path: '/admin/readings',
  operationId: 'listAdminReadings',
  summary: 'Reading review queue (flagged, pending, by round).',
  tags,
  'x-swums-owner': 'B2.01',
  security: security.staff,
  request: {
    query: PageQuerySchema.extend({
      status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'REREAD_REQUESTED', 'SUPERSEDED']).optional(),
      round_date: DateSchema.optional(),
      flagged: BooleanQuerySchema.optional(),
    }),
  },
  responses: responses(
    { 200: json(pageOf(ReadingSchema, 'AdminReadingPage'), 'Readings.', { items: [readingExample], next_cursor: null }) },
    staffErrors,
  ),
})

export const reviewReadingRoute = createRoute({
  method: 'post',
  path: '/admin/readings/{id}/review',
  operationId: 'reviewReading',
  tags,
  'x-swums-owner': 'B2.01',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(
      z
        .object({
          action: ReadingReviewActionSchema,
          reason: ReasonSchema.optional(),
          round_date: DateSchema.optional().openapi({
            description: 'Required when assigning a round outside the 22nd–28th window.',
          }),
        })
        .openapi('ReadingReviewBody'),
      { action: 'APPROVE' },
    ),
  },
  responses: responses(
    { 200: json(ReadingSchema, 'Updated reading.', { ...readingExample, status: 'APPROVED' }) },
    notFound,
    conflict('PERIOD_LOCKED or DUPLICATE conflict.'),
    staffErrors,
  ),
})

export const createAdminReadingRoute = createRoute({
  method: 'post',
  path: '/admin/readings',
  operationId: 'createAdminReading',
  summary: 'Admin reading entry fallback (spec §8.1).',
  tags,
  'x-swums-owner': 'B2.01',
  security: security.staff,
  request: {
    body: jsonBody(
      z
        .object({
          meter_id: UuidSchema,
          reading_value: VolumeM3Schema,
          reading_date: DateSchema,
          round_date: DateSchema.optional(),
          source: z.enum(['ADMIN_ENTRY', 'IMPORT']).default('ADMIN_ENTRY'),
        })
        .openapi('AdminReadingBody'),
      {
        meter_id: ids.meter,
        reading_value: '1250.000',
        reading_date: '2026-12-25',
        source: 'ADMIN_ENTRY',
      },
    ),
  },
  responses: responses(
    {
      201: json(ReadingSchema, 'Stored.', {
        ...readingExample,
        source: 'ADMIN_ENTRY' as const,
        client_reading_id: null,
        captured_at_device: null,
      }),
    },
    conflict('PERIOD_LOCKED.'),
    staffErrors,
  ),
})

export const importReadingsRoute = createRoute({
  method: 'post',
  path: '/admin/readings/import',
  operationId: 'importReadings',
  summary: 'CSV import of readings (preview then confirm).',
  tags,
  'x-swums-owner': 'B2.01',
  security: security.staff,
  request: {
    body: jsonBody(
      z
        .object({
          csv: z.string().min(1),
          dry_run: z.boolean().default(true),
          import_id: UuidSchema.optional().openapi({ description: 'Required when dry_run is false.' }),
        })
        .openapi('ReadingsImportBody'),
      { csv: 'serial_number,reading_value,reading_date\nTEST-MTR-0001,1250.000,2026-12-25\n', dry_run: true },
    ),
  },
  responses: responses(
    { 200: json(ImportPreviewSchema, 'Preview or confirm result.', importPreviewExample) },
    staffErrors,
  ),
})

// --- Billing runs ---

export const listBillingRunsRoute = createRoute({
  method: 'get',
  path: '/admin/billing-runs',
  operationId: 'listBillingRuns',
  tags,
  'x-swums-owner': 'B2.06',
  security: security.staff,
  request: { query: PageQuerySchema },
  responses: responses(
    {
      200: json(pageOf(BillingRunSchema, 'BillingRunPage'), 'Runs.', {
        items: [billingRunExample],
        next_cursor: null,
      }),
    },
    staffErrors,
  ),
})

export const createBillingRunRoute = createRoute({
  method: 'post',
  path: '/admin/billing-runs',
  operationId: 'createBillingRun',
  summary: 'Create a DRAFT run for a period. Only one non-cancelled run per period (INV-18).',
  tags,
  'x-swums-owner': 'B2.06',
  security: security.staff,
  request: {
    body: jsonBody(
      z.object({ billing_period: BillingPeriodSchema }).openapi('CreateBillingRunBody'),
      { billing_period: '2026-12' },
    ),
  },
  responses: responses(
    {
      201: json(BillingRunSchema, 'DRAFT run.', { ...billingRunExample, status: 'DRAFT', counts: { ok: 0, skipped_needs_reading: 0, error: 0 } }),
    },
    conflict('RUN_EXISTS.'),
    staffErrors,
  ),
})

export const getBillingRunRoute = createRoute({
  method: 'get',
  path: '/admin/billing-runs/{id}',
  operationId: 'getBillingRun',
  tags,
  'x-swums-owner': 'B2.06',
  security: security.staff,
  request: { params: IdParams },
  responses: responses(
    { 200: json(BillingRunSchema, 'Run.', billingRunExample) },
    notFound,
    staffErrors,
  ),
})

export const listBillingRunItemsRoute = createRoute({
  method: 'get',
  path: '/admin/billing-runs/{id}/items',
  operationId: 'listBillingRunItems',
  tags,
  'x-swums-owner': 'B2.06',
  security: security.staff,
  request: {
    params: IdParams,
    query: PageQuerySchema.extend({
      status: z.enum(['OK', 'SKIPPED_NEEDS_READING', 'ERROR']).optional(),
    }),
  },
  responses: responses(
    {
      200: json(pageOf(BillingRunItemSchema, 'BillingRunItemPage'), 'Items.', {
        items: [
          {
            account_id: ids.account,
            account_number: 'H12',
            status: 'OK',
            message: null,
            invoice_id: ids.invoice,
          },
        ],
        next_cursor: null,
      }),
    },
    notFound,
    staffErrors,
  ),
})

export const calculateBillingRunRoute = createRoute({
  method: 'post',
  path: '/admin/billing-runs/{id}/calculate',
  operationId: 'calculateBillingRun',
  tags,
  'x-swums-owner': 'B2.06',
  security: security.staff,
  request: { params: IdParams },
  responses: responses(
    { 202: json(BillingRunSchema, 'CALCULATING / CALCULATED.', billingRunExample) },
    notFound,
    conflict('INVALID_TRANSITION.'),
    staffErrors,
  ),
})

export const approveBillingRunRoute = createRoute({
  method: 'post',
  path: '/admin/billing-runs/{id}/approve',
  operationId: 'approveBillingRun',
  summary: 'Second approver required when more than one admin exists (spec §7.3).',
  tags,
  'x-swums-owner': 'B2.06',
  security: security.staff,
  request: { params: IdParams },
  responses: responses(
    {
      200: json(BillingRunSchema, 'APPROVED.', {
        ...billingRunExample,
        status: 'APPROVED',
        approved_by: ownerEmail,
      }),
    },
    notFound,
    conflict('INVALID_TRANSITION or SAME_APPROVER.'),
    staffErrors,
  ),
})

export const postBillingRunRoute = createRoute({
  method: 'post',
  path: '/admin/billing-runs/{id}/post',
  operationId: 'postBillingRun',
  summary: 'Post: dump-gate unless overridden with a reason (INV-18).',
  tags,
  'x-swums-owner': 'B2.06',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(
      z.object({ dump_override_reason: ReasonSchema.optional() }).openapi('PostBillingRunBody'),
      {},
    ),
  },
  responses: responses(
    {
      202: json(BillingRunSchema, 'POSTED.', {
        ...billingRunExample,
        status: 'POSTED',
        approved_by: ownerEmail,
        posted_at: '2027-01-01T10:00:00+03:00',
      }),
    },
    notFound,
    conflict('DUMP_GATE_BLOCKED or INVALID_TRANSITION.'),
    staffErrors,
  ),
})

export const dispatchBillingRunRoute = createRoute({
  method: 'post',
  path: '/admin/billing-runs/{id}/dispatch',
  operationId: 'dispatchBillingRun',
  summary: 'Enqueue PDF and Bill-ready SMS after posting (B2.08).',
  tags,
  'x-swums-owner': 'B2.08',
  security: security.staff,
  request: { params: IdParams },
  responses: responses(
    {
      202: json(BillingRunSchema, 'DISPATCHED.', {
        ...billingRunExample,
        status: 'DISPATCHED',
        approved_by: ownerEmail,
        posted_at: '2027-01-01T10:00:00+03:00',
      }),
    },
    notFound,
    conflict('INVALID_TRANSITION.'),
    staffErrors,
  ),
})

export const cancelBillingRunRoute = createRoute({
  method: 'post',
  path: '/admin/billing-runs/{id}/cancel',
  operationId: 'cancelBillingRun',
  tags,
  'x-swums-owner': 'B2.06',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(z.object({ reason: ReasonSchema }).openapi('CancelBillingRunBody'), {
      reason: 'Wrong period selected',
    }),
  },
  responses: responses(
    {
      200: json(BillingRunSchema, 'CANCELLED.', { ...billingRunExample, status: 'CANCELLED' }),
    },
    notFound,
    conflict('INVALID_TRANSITION.'),
    staffErrors,
  ),
})

export const listAdminInvoicesRoute = createRoute({
  method: 'get',
  path: '/admin/invoices',
  operationId: 'listAdminInvoices',
  tags,
  'x-swums-owner': 'B2.06',
  security: security.staff,
  request: {
    query: PageQuerySchema.extend({
      billing_period: BillingPeriodSchema.optional(),
      account_id: UuidSchema.optional(),
    }),
  },
  responses: responses(
    {
      200: json(pageOf(InvoiceSchema.pick({
        id: true,
        invoice_number: true,
        account_id: true,
        account_number: true,
        billing_period: true,
        total_amount_kes: true,
        due_date: true,
        status: true,
        payment_status: true,
        posted_at: true,
        pdf_available: true,
      }).openapi('AdminInvoiceSummary'), 'AdminInvoicePage'), 'Invoices.', {
        items: [invoiceSummaryExample],
        next_cursor: null,
      }),
    },
    staffErrors,
  ),
})

export const getAdminInvoiceRoute = createRoute({
  method: 'get',
  path: '/admin/invoices/{id}',
  operationId: 'getAdminInvoice',
  tags,
  'x-swums-owner': 'B2.06',
  security: security.staff,
  request: { params: IdParams },
  responses: responses(
    { 200: json(InvoiceSchema, 'Invoice.', invoiceExample) },
    notFound,
    staffErrors,
  ),
})

export const setInvoiceNoLateFeeRoute = createRoute({
  method: 'post',
  path: '/admin/invoices/{id}/no-late-fee',
  operationId: 'setInvoiceNoLateFee',
  summary: 'Audited "no late fee" before a fee exists; not a waiver (spec §4).',
  tags,
  'x-swums-owner': 'B2.09',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(z.object({ reason: ReasonSchema }).openapi('NoLateFeeBody'), {
      reason: 'Office agreed hardship for this cycle',
    }),
  },
  responses: responses(
    { 200: json(InvoiceSchema, 'Updated.', { ...invoiceExample, no_late_fee: true }) },
    notFound,
    conflict('ALREADY_WAIVED or fee already exists.'),
    staffErrors,
  ),
})

// --- Payments / unmatched / corrections ---

export const listPaymentsRoute = createRoute({
  method: 'get',
  path: '/admin/payments',
  operationId: 'listPayments',
  tags,
  'x-swums-owner': 'B1.15',
  security: security.staff,
  request: {
    query: PageQuerySchema.merge(DateRangeQuerySchema).extend({
      status: z.enum(['UNMATCHED', 'CONFIRMED', 'REVERSED']).optional(),
      dismissed: BooleanQuerySchema.optional().openapi({ description: 'Unmatched queue Dismissed filter.' }),
      method: z.enum(['PAYBILL', 'TILL', 'STK_PUSH', 'CASH', 'BANK']).optional(),
    }),
  },
  responses: responses(
    {
      200: json(pageOf(PaymentSchema, 'PaymentPage'), 'Payments.', {
        items: [unmatchedPaymentExample],
        next_cursor: null,
      }),
    },
    staffErrors,
  ),
})

export const assignPaymentRoute = createRoute({
  method: 'post',
  path: '/admin/payments/{id}/assign',
  operationId: 'assignPayment',
  summary: 'Assign an UNMATCHED payment: ledger and allocation in one transaction (spec §5.2).',
  tags,
  'x-swums-owner': 'B1.15',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(z.object({ account_id: UuidSchema }).openapi('AssignPaymentBody'), {
      account_id: ids.account,
    }),
  },
  responses: responses(
    {
      200: json(PaymentSchema, 'CONFIRMED.', {
        ...unmatchedPaymentExample,
        account_id: ids.account,
        status: 'CONFIRMED',
      }),
    },
    notFound,
    conflict('Already assigned or REVERSED.'),
    staffErrors,
  ),
})

export const dismissPaymentRoute = createRoute({
  method: 'post',
  path: '/admin/payments/{id}/dismiss',
  operationId: 'dismissPayment',
  summary: 'Dismiss UNMATCHED with a reason; status stays UNMATCHED under the Dismissed filter (spec §4).',
  tags,
  'x-swums-owner': 'B1.15',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(z.object({ reason: ReasonSchema }).openapi('DismissPaymentBody'), {
      reason: 'Cannot identify payer; leave until statement arrives',
    }),
  },
  responses: responses(
    {
      200: json(PaymentSchema, 'Dismissed.', {
        ...unmatchedPaymentExample,
        dismissed_at: '2027-01-14T12:00:00+03:00',
        dismissed_by: staffEmail,
        dismiss_reason: 'Cannot identify payer; leave until statement arrives',
      }),
    },
    notFound,
    conflict('Already dismissed, or not UNMATCHED.'),
    staffErrors,
  ),
})

export const createManualPaymentRoute = createRoute({
  method: 'post',
  path: '/admin/payments',
  operationId: 'createManualPayment',
  summary: 'CASH or BANK entry by an admin (spec §5).',
  tags,
  'x-swums-owner': 'B1.15',
  security: security.staff,
  request: {
    body: jsonBody(
      z
        .object({
          account_id: UuidSchema,
          amount_kes: WholeShillingsSchema,
          method: ManualPaymentMethodSchema,
          paid_at: TimestampSchema,
          reference: z.string().min(1).max(64).optional(),
        })
        .openapi('ManualPaymentBody'),
      {
        account_id: ids.account,
        amount_kes: '3370',
        method: 'CASH',
        paid_at: '2027-01-14T09:30:00+03:00',
        reference: 'OFFICE-001',
      },
    ),
  },
  responses: responses(
    {
      201: json(PaymentSchema, 'CONFIRMED.', {
        ...paymentExample,
        method: 'CASH',
        transaction_ref: 'OFFICE-001',
        entered_by: staffEmail,
      }),
    },
    notFound,
    conflict('transaction_ref already used by a different payment.'),
    staffErrors,
  ),
})

export const createPaymentCorrectionRoute = createRoute({
  method: 'post',
  path: '/admin/payments/{id}/corrections',
  operationId: 'createPaymentCorrection',
  summary: 'REVERSE or REASSIGN. Second approver when more than one admin exists (INV-07, INV-08).',
  tags,
  'x-swums-owner': 'B1.17',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(
      z
        .object({
          kind: CorrectionKindSchema,
          to_account_id: UuidSchema.optional(),
          reason: ReasonSchema,
        })
        .openapi('PaymentCorrectionBody'),
      { kind: 'REASSIGN', to_account_id: ids.account2, reason: 'Wrong account number typed by payer' },
    ),
  },
  responses: responses(
    { 201: json(PaymentCorrectionSchema, 'Correction recorded (may await approval).', correctionExample) },
    notFound,
    conflict('SAME_APPROVER or already reversed.'),
    staffErrors,
  ),
})

export const createCreditNoteRoute = createRoute({
  method: 'post',
  path: '/admin/accounts/{accountId}/credit-notes',
  operationId: 'createCreditNote',
  summary: 'Append-only CREDIT_NOTE; FIFO allocates preferring original_invoice_id (INV-07).',
  tags,
  'x-swums-owner': 'B1.17',
  security: security.staff,
  request: {
    params: AccountParams,
    body: jsonBody(
      z
        .object({
          amount_kes: LedgerMoneySchema,
          reason: ReasonSchema,
          original_invoice_id: UuidSchema.optional(),
        })
        .openapi('CreditNoteBody'),
      { amount_kes: '100.00', reason: 'Billing error on sample invoice', original_invoice_id: ids.invoice },
    ),
  },
  responses: responses(
    { 201: json(NoteSchema, 'Credit note.', noteExample) },
    notFound,
    conflict('Allocation invariant failed, or invoice does not belong to the account.'),
    staffErrors,
  ),
})

export const createDebitNoteRoute = createRoute({
  method: 'post',
  path: '/admin/accounts/{accountId}/debit-notes',
  operationId: 'createDebitNote',
  summary: 'Append-only DEBIT_NOTE; FIFO allocates oldest first (INV-07).',
  tags,
  'x-swums-owner': 'B1.17',
  security: security.staff,
  request: {
    params: AccountParams,
    body: jsonBody(
      z
        .object({
          amount_kes: LedgerMoneySchema,
          reason: ReasonSchema,
          original_invoice_id: UuidSchema.optional(),
        })
        .openapi('DebitNoteBody'),
      { amount_kes: '50.00', reason: 'Underbilled fixed charge' },
    ),
  },
  responses: responses(
    {
      201: json(NoteSchema, 'Debit note.', {
        ...noteExample,
        kind: 'DEBIT_NOTE',
        amount_kes: '50.00',
        original_invoice_id: null,
      }),
    },
    notFound,
    conflict('Allocation invariant failed, or invoice does not belong to the account.'),
    staffErrors,
  ),
})

export const waiveLateFeeRoute = createRoute({
  method: 'post',
  path: '/admin/late-fees/{id}/waive',
  operationId: 'waiveLateFee',
  summary: 'One transaction: reverse allocations, post CREDIT_NOTE to that LATE_FEE, set WAIVED, re-allocate (INV-08).',
  tags,
  'x-swums-owner': 'B1.17',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(z.object({ reason: ReasonSchema }).openapi('WaiveLateFeeBody'), {
      reason: 'Fee applied after payment moved to this account',
    }),
  },
  responses: responses(
    { 200: json(LateFeeSchema, 'WAIVED.', { ...lateFeeExample, status: 'WAIVED' }) },
    notFound,
    conflict('ALREADY_WAIVED.'),
    staffErrors,
  ),
})

export const listLateFeesRoute = createRoute({
  method: 'get',
  path: '/admin/late-fees',
  operationId: 'listLateFees',
  tags,
  'x-swums-owner': 'B2.09',
  security: security.staff,
  request: {
    query: PageQuerySchema.extend({ status: z.enum(['OPEN', 'WAIVED']).optional() }),
  },
  responses: responses(
    { 200: json(pageOf(LateFeeSchema, 'LateFeePage'), 'Late fees.', { items: [lateFeeExample], next_cursor: null }) },
    staffErrors,
  ),
})

export const runLateFeeJobRoute = createRoute({
  method: 'post',
  path: '/admin/late-fee-job/run',
  operationId: 'runLateFeeJob',
  summary: 'Manual late-fee run with the same safe-to-run check; owner-only force with reason (INV-12).',
  tags,
  'x-swums-owner': 'B2.09',
  security: security.staff,
  request: {
    body: jsonBody(
      z
        .object({
          force: z.boolean().default(false),
          reason: ReasonSchema.optional(),
          as_of_date: DateSchema.optional(),
        })
        .openapi('LateFeeJobBody'),
      { force: false },
    ),
  },
  responses: responses(
    { 202: json(LateFeeJobRunSchema, 'Job outcome.', lateFeeJobExample) },
    conflict('OWNER_ONLY when force without owner, or gates still blocking.'),
    staffErrors,
  ),
})

export const listDisconnectionsRoute = createRoute({
  method: 'get',
  path: '/admin/disconnections',
  operationId: 'listDisconnections',
  summary: 'Derived daily query: late unpaid invoice with notice proof (INV-20).',
  tags,
  'x-swums-owner': 'B2.09',
  security: security.staff,
  request: { query: PageQuerySchema },
  responses: responses(
    {
      200: json(pageOf(DisconnectionEntrySchema, 'DisconnectionPage'), 'List.', {
        items: [disconnectionExample],
        next_cursor: null,
      }),
    },
    staffErrors,
  ),
})

// --- Reconciliation / statements (B2.04 / INV-13) ---

export const listStatementsRoute = createRoute({
  method: 'get',
  path: '/admin/statements',
  operationId: 'listStatements',
  summary: 'Lists imported Paybill statements and their covered_through dates (INV-13).',
  tags,
  'x-swums-owner': 'B2.04',
  security: security.staff,
  request: { query: PageQuerySchema },
  responses: responses(
    {
      200: json(pageOf(StatementImportSchema, 'StatementImportPage'), 'Statements.', {
        items: [statementExample],
        next_cursor: null,
      }),
    },
    staffErrors,
  ),
})

export const importStatementRoute = createRoute({
  method: 'post',
  path: '/admin/statements/import',
  operationId: 'importStatement',
  summary: 'Paybill statement CSV; stores covered_through (INV-13).',
  tags,
  'x-swums-owner': 'B2.04',
  security: security.staff,
  request: {
    body: jsonBody(
      z
        .object({
          csv: z.string().min(1),
          covered_through: DateSchema,
        })
        .openapi('StatementImportBody'),
      {
        csv: 'TransID,Amount,TransTime,BillRefNumber\nTESTTX0001,3370,20270114093000,H12\n',
        covered_through: '2027-01-15',
      },
    ),
  },
  responses: responses(
    { 201: json(StatementImportSchema, 'Imported.', statementExample) },
    staffErrors,
  ),
})

export const getReconciliationRoute = createRoute({
  method: 'get',
  path: '/admin/statements/{id}/reconciliation',
  operationId: 'getReconciliation',
  summary: 'PAYBILL and STK_PUSH only; CASH, BANK and TILL never appear as differences.',
  tags,
  'x-swums-owner': 'B2.04',
  security: security.staff,
  request: { params: IdParams },
  responses: responses(
    {
      200: json(ReconciliationSchema, 'Reconciliation.', {
        statement: statementExample,
        clean_through: '2027-01-15',
        differences: [],
      }),
    },
    notFound,
    staffErrors,
  ),
})

// --- Dead letters (R2) ---

export const listDeadLettersRoute = createRoute({
  method: 'get',
  path: '/admin/dead-letters',
  operationId: 'listDeadLetters',
  summary: 'Lists R2 only; works with the database down (INV-04).',
  tags,
  'x-swums-owner': 'B1.14',
  security: security.staff,
  request: {
    query: PageQuerySchema.extend({
      queue: z.string().optional(),
      open_only: BooleanQuerySchema.optional(),
    }),
  },
  responses: responses(
    {
      200: json(pageOf(DeadLetterSchema, 'DeadLetterPage'), 'Dead letters.', {
        items: [deadLetterExample],
        next_cursor: null,
      }),
    },
    staffErrors,
  ),
})

export const replayDeadLetterRoute = createRoute({
  method: 'post',
  path: '/admin/dead-letters/replay',
  operationId: 'replayDeadLetter',
  summary: 'Replay into the original queue; writes a marker under dead-letter-handled/.',
  tags,
  'x-swums-owner': 'B1.14',
  security: security.staff,
  request: {
    body: jsonBody(z.object({ key: z.string().min(1) }).openapi('ReplayDeadLetterBody'), {
      key: deadLetterExample.key,
    }),
  },
  responses: responses(
    {
      200: json(DeadLetterSchema, 'Replay marker written.', {
        ...deadLetterExample,
        handled: {
          action: 'REPLAYED',
          by: staffEmail,
          at: '2027-01-14T12:30:00+03:00',
          reason: null,
        },
      }),
    },
    notFound,
    staffErrors,
  ),
})

export const dismissDeadLetterRoute = createRoute({
  method: 'post',
  path: '/admin/dead-letters/dismiss',
  operationId: 'dismissDeadLetter',
  summary: 'Dismiss with reason; object stays, marker written, no longer blocks late fees.',
  tags,
  'x-swums-owner': 'B1.14',
  security: security.staff,
  request: {
    body: jsonBody(
      z.object({ key: z.string().min(1), reason: ReasonSchema }).openapi('DismissDeadLetterBody'),
      { key: deadLetterExample.key, reason: 'Poison message inspected; ignore' },
    ),
  },
  responses: responses(
    {
      200: json(DeadLetterSchema, 'Dismiss marker written.', {
        ...deadLetterExample,
        handled: {
          action: 'DISMISSED',
          by: staffEmail,
          at: '2027-01-14T12:30:00+03:00',
          reason: 'Poison message inspected; ignore',
        },
      }),
    },
    notFound,
    staffErrors,
  ),
})

// --- Notifications ---

export const listNotificationsRoute = createRoute({
  method: 'get',
  path: '/admin/notifications',
  operationId: 'listNotifications',
  tags,
  'x-swums-owner': 'B2.02',
  security: security.staff,
  request: {
    query: PageQuerySchema.extend({
      kind: z
        .enum(['BILL', 'REMINDER_12', 'REMINDER_15', 'RECEIPT', 'LATE_FEE_NOTICE', 'SIGNIN_OTP', 'SIGNED_LINK'])
        .optional(),
      status: z.enum(['PENDING', 'SENDING', 'SENT', 'FAILED']).optional(),
      account_id: UuidSchema.optional(),
    }),
  },
  responses: responses(
    {
      200: json(pageOf(NotificationSchema, 'NotificationPage'), 'Notifications.', {
        items: [notificationExample],
        next_cursor: null,
      }),
    },
    staffErrors,
  ),
})

export const createManualNoticesRoute = createRoute({
  method: 'post',
  path: '/admin/notifications/manual',
  operationId: 'createManualNotices',
  summary: 'Bulk MANUAL notices; recorded_at is now and cannot be back-dated (INV-14, INV-15).',
  tags,
  'x-swums-owner': 'B2.02',
  security: security.staff,
  request: {
    body: jsonBody(
      z
        .object({
          account_ids: z.array(UuidSchema).min(1),
          kind: ManualNoticeKindSchema,
          period: BillingPeriodSchema,
          note: z.string().max(500).optional(),
          /**
           * Optional. Must not be before server "now" (INV-14: cannot back-date).
           * Stored recorded_at is always the server clock; a past value is rejected.
           */
          recorded_at: TimestampSchema.optional(),
        })
        .openapi('ManualNoticesBody'),
      { account_ids: [ids.account], kind: 'BILL', period: '2026-12' },
    ),
  },
  responses: responses(
    {
      201: json(
        z.object({ created: z.number().int().min(0), notifications: z.array(NotificationSchema) }).openapi('ManualNoticesResult'),
        'Created.',
        {
          created: 1,
          notifications: [
            {
              ...notificationExample,
              channel: 'MANUAL',
              provider_message_id: null,
              provider_status_code: null,
              dlr_status: null,
              delivered_at: null,
              cost: null,
              recorded_by: staffEmail,
              recorded_at: '2027-01-12T11:00:00+03:00',
            },
          ],
        },
      ),
    },
    notFound,
    conflict('MANUAL notice already exists for this account, period, and kind.'),
    staffErrors,
  ),
})

// --- Tariff / settings ---

export const listTariffsRoute = createRoute({
  method: 'get',
  path: '/admin/tariffs',
  operationId: 'listTariffs',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: { query: PageQuerySchema },
  responses: responses(
    { 200: json(pageOf(TariffSchema, 'TariffPage'), 'Tariffs.', { items: [tariffExample], next_cursor: null }) },
    staffErrors,
  ),
})

export const getTariffRoute = createRoute({
  method: 'get',
  path: '/admin/tariffs/{id}',
  operationId: 'getTariff',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: { params: IdParams },
  responses: responses({ 200: json(TariffSchema, 'Tariff.', tariffExample) }, notFound, staffErrors),
})

export const publishTariffRoute = createRoute({
  method: 'post',
  path: '/admin/tariffs/{id}/publish',
  operationId: 'publishTariff',
  summary: 'Publish a DRAFT tariff version; second approver when more than one admin exists.',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: { params: IdParams },
  responses: responses(
    { 200: json(TariffSchema, 'PUBLISHED.', tariffExample) },
    notFound,
    conflict('SAME_APPROVER or overlapping published ranges.'),
    staffErrors,
  ),
})

export const getBillingSettingsRoute = createRoute({
  method: 'get',
  path: '/admin/billing-settings',
  operationId: 'getBillingSettings',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  responses: responses(
    { 200: json(BillingSettingsSchema, 'Current settings.', settingsExample) },
    staffErrors,
  ),
})

export const updateBillingSettingsRoute = createRoute({
  method: 'put',
  path: '/admin/billing-settings',
  operationId: 'updateBillingSettings',
  summary: 'Creates a new effective-dated version; never mutates an old one.',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    body: jsonBody(
      BillingSettingsSchema.omit({ id: true }).openapi('BillingSettingsBody'),
      {
        effective_from: '2027-02-01',
        late_fee_kes: '150',
        deposit_kes: '0',
        reconnection_fee_kes: '0',
        vat_enabled: false,
        vat_rate: null,
        due_day: 15,
        proof_days_before_due: 3,
        reminder_days: [12, 15],
        late_fee_day: 16,
        late_fee_block_alert_days: 4,
      },
    ),
  },
  responses: responses(
    { 201: json(BillingSettingsSchema, 'New version.', { ...settingsExample, effective_from: '2027-02-01' }) },
    staffErrors,
  ),
})

// --- Approvals / imports / reports ---

export const listApprovalsRoute = createRoute({
  method: 'get',
  path: '/admin/approvals',
  operationId: 'listApprovals',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    query: PageQuerySchema.extend({ status: ApprovalStatusSchema.optional() }),
  },
  responses: responses(
    {
      200: json(pageOf(ApprovalSchema, 'ApprovalPage'), 'Inbox.', {
        items: [approvalExample],
        next_cursor: null,
      }),
    },
    staffErrors,
  ),
})

export const decideApprovalRoute = createRoute({
  method: 'post',
  path: '/admin/approvals/{id}/decide',
  operationId: 'decideApproval',
  tags,
  'x-swums-owner': 'B3.03',
  security: security.staff,
  request: {
    params: IdParams,
    body: jsonBody(
      z
        .object({
          decision: z.enum(['APPROVE', 'REJECT']),
          reason: ReasonSchema.optional(),
        })
        .openapi('DecideApprovalBody'),
      { decision: 'APPROVE' },
    ),
  },
  responses: responses(
    {
      200: json(ApprovalSchema, 'Decided.', {
        ...approvalExample,
        status: 'APPROVED',
        decided_by: ownerEmail,
        decided_at: '2027-01-14T12:00:00+03:00',
      }),
    },
    notFound,
    conflict('SAME_APPROVER.'),
    staffErrors,
  ),
})

export const getAccountImportTemplateRoute = createRoute({
  method: 'get',
  path: '/admin/imports/accounts/template',
  operationId: 'getAccountImportTemplate',
  tags,
  'x-swums-owner': 'B3.04',
  security: security.staff,
  responses: responses(
    {
      200: csv('CSV template for the 50 accounts.', ACCOUNT_IMPORT_TEMPLATE),
    },
    staffErrors,
  ),
})

export const previewAccountImportRoute = createRoute({
  method: 'post',
  path: '/admin/imports/accounts/preview',
  operationId: 'previewAccountImport',
  summary: 'Dry-run validation of estate account import (CSV or JSON rows). No database writes.',
  tags,
  'x-swums-owner': 'B3.04',
  security: security.staff,
  request: {
    body: jsonBody(AccountImportBodySchema, {
      csv: `${ACCOUNT_IMPORT_TEMPLATE}H12,Test Resident A,+254700000001,,House H12,DOMESTIC,2026-11-10,1200.000,0,TEST-MTR-0001,5,,,\n`,
    }),
  },
  responses: responses(
    { 200: json(ImportPreviewSchema, 'Preview with validation errors.', importPreviewExample) },
    staffErrors,
  ),
})

export const confirmAccountImportRoute = createRoute({
  method: 'post',
  path: '/admin/imports/accounts/confirm',
  operationId: 'confirmAccountImport',
  summary:
    'Commit a validated account import: customers, properties, accounts, meters, opening readings, OPENING_BALANCE ledger entries (spec §4, §14). Optional Idempotency-Key header returns the prior commit without double-posting.',
  tags,
  'x-swums-owner': 'B3.04',
  security: security.staff,
  request: {
    body: jsonBody(ConfirmAccountImportBodySchema, {
      import_id: ids.accountImport,
      csv: `${ACCOUNT_IMPORT_TEMPLATE}H12,Test Resident A,+254700000001,,House H12,DOMESTIC,2026-11-10,1200.000,0,TEST-MTR-0001,5,,,\n`,
      content_sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    }),
  },
  responses: responses(
    {
      201: json(AccountImportResultSchema, 'Imported.', {
        imported: 48,
        import_id: ids.accountImport,
        content_sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        net_opening_balance_kes: '1300.00',
      }),
    },
    notFound,
    conflict('Import id or content hash mismatch, or batch has validation errors.'),
    staffErrors,
  ),
})

export const getReportRoute = createRoute({
  method: 'get',
  path: '/admin/reports/{report}',
  operationId: 'getReport',
  summary:
    'One of the five launch reports as JSON (collections-by-day, aged-debtors, unmatched-payments, consumption-by-meter, revenue-vs-collection).',
  tags,
  'x-swums-owner': 'B3.02',
  security: security.staff,
  request: {
    params: z.object({ report: ReportIdSchema }),
    query: ReportQuerySchema,
  },
  responses: responses(
    { 200: json(ReportSchema, 'JSON rows.', reportExample) },
    notFound,
    staffErrors,
  ),
})

export const getReportCsvRoute = createRoute({
  method: 'get',
  path: '/admin/reports/{report}/csv',
  operationId: 'getReportCsv',
  summary: 'Plain CSV download of the same report (spec §2.2). RFC 4180 with formula-injection neutralization.',
  tags,
  'x-swums-owner': 'B3.02',
  security: security.staff,
  request: {
    params: z.object({ report: ReportIdSchema }),
    query: ReportQuerySchema,
  },
  responses: responses(
    {
      200: csv(
        'CSV download (text/csv; charset=utf-8, Content-Disposition attachment).',
        'day,channel,payment_count,total_kes\r\n2027-01-14,PAYBILL,2,3370\r\n',
      ),
    },
    notFound,
    staffErrors,
  ),
})

export const adminRoutes = [
  getAdminMeRoute,
  getAdminDashboardRoute,
  listCustomersRoute,
  createCustomerRoute,
  getCustomerRoute,
  updateCustomerRoute,
  createCustomerDataRightsRoute,
  listAccountsRoute,
  createAccountRoute,
  getAccountRoute,
  listAccountLedgerRoute,
  listMetersRoute,
  createMeterRoute,
  assignMeterRoute,
  createMeterSwapRoute,
  listAdminReadingsRoute,
  reviewReadingRoute,
  createAdminReadingRoute,
  importReadingsRoute,
  listBillingRunsRoute,
  createBillingRunRoute,
  getBillingRunRoute,
  listBillingRunItemsRoute,
  calculateBillingRunRoute,
  approveBillingRunRoute,
  postBillingRunRoute,
  dispatchBillingRunRoute,
  cancelBillingRunRoute,
  listAdminInvoicesRoute,
  getAdminInvoiceRoute,
  setInvoiceNoLateFeeRoute,
  listPaymentsRoute,
  assignPaymentRoute,
  dismissPaymentRoute,
  createManualPaymentRoute,
  createPaymentCorrectionRoute,
  createCreditNoteRoute,
  createDebitNoteRoute,
  waiveLateFeeRoute,
  listLateFeesRoute,
  runLateFeeJobRoute,
  listDisconnectionsRoute,
  listStatementsRoute,
  importStatementRoute,
  getReconciliationRoute,
  listDeadLettersRoute,
  replayDeadLetterRoute,
  dismissDeadLetterRoute,
  listNotificationsRoute,
  createManualNoticesRoute,
  listTariffsRoute,
  getTariffRoute,
  publishTariffRoute,
  getBillingSettingsRoute,
  updateBillingSettingsRoute,
  listApprovalsRoute,
  decideApprovalRoute,
  getAccountImportTemplateRoute,
  previewAccountImportRoute,
  confirmAccountImportRoute,
  getReportRoute,
  getReportCsvRoute,
] as const
