import type { z } from '@hono/zod-openapi'
import type {
  AccountSchema,
  CustomerSchema,
  InvoiceSchema,
  InvoiceSummarySchema,
  MeterSchema,
  NotificationSchema,
  PaymentIntentSchema,
  PaymentSchema,
  PropertySchema,
  ReadingSchema,
  TariffSchema,
} from './resources'

/**
 * Synthetic example payloads. They feed openapi.json and the MSW mocks.
 * No real resident data: names, phones, e-mails and addresses are invented,
 * ids are obviously fake, and amounts follow the spec's worked examples.
 */
export const ids = {
  customer: '10000000-0000-4000-8000-000000000001',
  customer2: '10000000-0000-4000-8000-000000000002',
  account: '20000000-0000-4000-8000-000000000001',
  account2: '20000000-0000-4000-8000-000000000002',
  property: '30000000-0000-4000-8000-000000000001',
  meter: '40000000-0000-4000-8000-000000000001',
  meter2: '40000000-0000-4000-8000-000000000002',
  reading: '50000000-0000-4000-8000-000000000001',
  clientReading: '58000000-0000-4000-8000-000000000001',
  invoice: '60000000-0000-4000-8000-000000000001',
  invoiceLine: '61000000-0000-4000-8000-000000000001',
  invoiceLine2: '61000000-0000-4000-8000-000000000002',
  payment: '70000000-0000-4000-8000-000000000001',
  billingRun: '80000000-0000-4000-8000-000000000001',
  tariff: '90000000-0000-4000-8000-000000000001',
  intent: 'a0000000-0000-4000-8000-000000000001',
  ledgerEntry: 'b0000000-0000-4000-8000-000000000001',
  ledgerEntry2: 'b0000000-0000-4000-8000-000000000002',
  note: 'c0000000-0000-4000-8000-000000000001',
  lateFee: 'd0000000-0000-4000-8000-000000000001',
  notification: 'e0000000-0000-4000-8000-000000000001',
  accountImport: 'f0000000-0000-4000-8000-000000000001',
  approval: 'f1000000-0000-4000-8000-000000000001',
  correction: 'f2000000-0000-4000-8000-000000000001',
  statement: 'f3000000-0000-4000-8000-000000000001',
  swap: 'f4000000-0000-4000-8000-000000000001',
  supabaseUser: 'f5000000-0000-4000-8000-000000000001',
  settings: 'f6000000-0000-4000-8000-000000000001',
  lateFeeJob: 'f7000000-0000-4000-8000-000000000001',
} as const

export const staffEmail = 'clerk@example.com'
export const ownerEmail = 'owner@example.com'

export const customerExample = {
  id: ids.customer,
  name: 'Test Resident A',
  phone: '+254700000001',
  email: 'resident.a@example.com',
  status: 'ACTIVE',
} satisfies z.input<typeof CustomerSchema>

export const propertyExample = {
  id: ids.property,
  address: 'House H12, Example Estate, Syokimau',
  lr_number: null,
  geo: { lat: -1.36, lng: 36.93 },
} satisfies z.input<typeof PropertySchema>

export const accountExample = {
  id: ids.account,
  account_number: 'H12',
  customer_id: ids.customer,
  property_id: ids.property,
  property_address: propertyExample.address,
  status: 'ACTIVE',
  tariff_category: 'DOMESTIC',
  opened_on: '2026-11-10',
  closed_on: null,
  opening_balance_date: '2026-11-10',
} satisfies z.input<typeof AccountSchema>

export const meterExample = {
  id: ids.meter,
  serial_number: 'TEST-MTR-0001',
  make: 'ExampleMake',
  model: 'EM-15',
  installation_date: '2024-03-01',
  property_id: ids.property,
  dial_digits: 5,
  initial_reading_m3: '1200.000',
  status: 'INSTALLED',
} satisfies z.input<typeof MeterSchema>

export const readingExample = {
  id: ids.reading,
  meter_id: ids.meter,
  reading_value: '1250.000',
  reading_date: '2026-12-25',
  round_date: '2026-12-25',
  consumption_m3: '25.000',
  status: 'PENDING',
  source: 'FIELD_APP',
  exception_code: 'NONE',
  flags: [],
  client_reading_id: ids.clientReading,
  captured_at_device: '2026-12-25T10:15:00+03:00',
  received_at_server: '2026-12-25T18:02:11+03:00',
  photo_ref: null,
} satisfies z.input<typeof ReadingSchema>

export const tariffExample = {
  id: ids.tariff,
  name: 'GN 2703 Domestic',
  version: 1,
  customer_category: 'DOMESTIC',
  effective_date: '2024-03-08',
  expiry_date: null,
  source: 'GN 2703',
  fixed_charge: '0.00',
  sewerage_percent: '0',
  status: 'PUBLISHED',
  published_by: ownerEmail,
  slabs: [
    { slab_no: 1, upper_m3: '6.000', rate_per_m3: '120.00' },
    { slab_no: 2, upper_m3: '20.000', rate_per_m3: '135.00' },
    { slab_no: 3, upper_m3: '50.000', rate_per_m3: '152.00' },
    { slab_no: 4, upper_m3: '100.000', rate_per_m3: '157.00' },
    { slab_no: 5, upper_m3: '300.000', rate_per_m3: '162.00' },
    { slab_no: 6, upper_m3: null, rate_per_m3: '170.00' },
  ],
} satisfies z.input<typeof TariffSchema>

export const invoiceSummaryExample = {
  id: ids.invoice,
  invoice_number: 'TEST-2026-12-0001',
  account_id: ids.account,
  account_number: 'H12',
  billing_period: '2026-12',
  total_amount_kes: '3370',
  due_date: '2027-01-15',
  status: 'POSTED',
  payment_status: 'UNPAID',
  posted_at: '2027-01-01T10:00:00+03:00',
  pdf_available: true,
} satisfies z.input<typeof InvoiceSummarySchema>

/** Spec §7.1 worked example: 25 m³ domestic bills KSh 3,370. */
export const invoiceExample = {
  ...invoiceSummaryExample,
  period_start: '2026-11-25',
  period_end: '2026-12-25',
  usage_m3: '25.000',
  proof_cutoff_date: '2027-01-12',
  tariff_label: 'Tariff: GN 2703 (interim, pending approved tariff)',
  no_late_fee: false,
  amount_allocated: '0.00',
  balance_brought_forward: '0.00',
  lines: [
    {
      id: ids.invoiceLine,
      line_type: 'WATER',
      description: 'Water 25 Nov–25 Dec',
      period_label: '25 Nov–25 Dec',
      quantity: '25.000',
      unit_rate: null,
      amount_kes: '3370.00',
    },
    {
      id: ids.invoiceLine2,
      line_type: 'ROUNDING',
      description: 'Rounding',
      period_label: null,
      quantity: null,
      unit_rate: null,
      amount_kes: '0.00',
    },
  ],
} satisfies z.input<typeof InvoiceSchema>

export const paymentExample = {
  id: ids.payment,
  account_id: ids.account,
  amount_kes: '3370',
  method: 'PAYBILL',
  transaction_ref: 'TESTTX0001',
  bill_ref: 'H12',
  paid_at: '2027-01-14T09:30:00+03:00',
  status: 'CONFIRMED',
  review_reason: null,
  entered_by: null,
  dismissed_at: null,
  dismissed_by: null,
  dismiss_reason: null,
} satisfies z.input<typeof PaymentSchema>

export const unmatchedPaymentExample = {
  ...paymentExample,
  id: '70000000-0000-4000-8000-000000000002',
  account_id: null,
  transaction_ref: 'TESTTX0002',
  bill_ref: 'H99',
  amount_kes: '1000',
  status: 'UNMATCHED',
} satisfies z.input<typeof PaymentSchema>

export const paymentIntentExample = {
  id: ids.intent,
  account_id: ids.account,
  amount_kes: '3370',
  status: 'PENDING',
  display: 'PENDING',
  result_code: null,
  payment_id: null,
  created_at: '2027-01-14T09:30:00+03:00',
  expires_at: '2027-01-14T09:45:00+03:00',
} satisfies z.input<typeof PaymentIntentSchema>

export const notificationExample = {
  id: ids.notification,
  account_id: ids.account,
  period: '2026-12',
  kind: 'BILL',
  channel: 'SMS',
  status: 'SENT',
  provider_message_id: 'ATXid_test_0001',
  provider_status_code: 101,
  dlr_status: 'Success',
  dlr_failure_reason: null,
  delivered_at: '2027-01-01T10:05:00+03:00',
  cost: 'KES 0.8000',
  recorded_by: null,
  recorded_at: null,
  created_at: '2027-01-01T10:01:00+03:00',
} satisfies z.input<typeof NotificationSchema>

/** A placeholder path token. Real tokens are Worker secrets (spec §9.3). */
export const examplePathToken = 'example-path-token-not-a-real-secret'
export const exampleSignedLinkToken = 'example-signed-link-token-not-real'
