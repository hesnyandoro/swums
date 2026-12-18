import type { Report } from '@swums/api-contract'
import { toCsv } from '../ui/csv'

const generatedAt = '2027-01-14T12:00:00+03:00'

/**
 * Synthetic report payloads for dev mocks and tests.
 * No resident data: account numbers and phones are the contract examples.
 */
export function reportFixture(report: string): Report | null {
  switch (report) {
    case 'collections-by-day':
      return {
        report,
        from: '2027-01-01',
        to: '2027-01-14',
        generated_at: generatedAt,
        columns: [
          { key: 'day', label: 'Day' },
          { key: 'channel', label: 'Channel' },
          { key: 'payment_count', label: 'Count' },
          { key: 'total_kes', label: 'Collected (KES)' },
        ],
        rows: [
          { day: '2027-01-14', channel: 'PAYBILL', payment_count: '2', total_kes: '3370' },
          { day: '2027-01-14', channel: 'CASH', payment_count: '1', total_kes: '500' },
          { day: 'TOTAL', channel: '', payment_count: '3', total_kes: '3870' },
        ],
      }
    case 'aged-debtors':
      return {
        report,
        from: null,
        to: '2027-01-14',
        generated_at: generatedAt,
        columns: [
          { key: 'account_number', label: 'Account' },
          { key: 'customer_name', label: 'Customer' },
          { key: 'account_status', label: 'Status' },
          { key: 'balance_kes', label: 'Balance (KES)' },
          { key: 'current_kes', label: 'Current' },
          { key: 'days_1_30_kes', label: '1–30 days' },
          { key: 'days_31_60_kes', label: '31–60 days' },
          { key: 'days_61_90_kes', label: '61–90 days' },
          { key: 'days_90_plus_kes', label: '90+ days' },
          { key: 'disconnection_eligible', label: 'Disconnection eligible' },
          { key: 'disconnection_reason', label: 'Why not listed / proof' },
          { key: 'oldest_due_date', label: 'Oldest due date' },
        ],
        rows: [
          {
            account_number: 'H12',
            customer_name: 'Amina Example',
            account_status: 'ACTIVE',
            balance_kes: '3370.00',
            current_kes: '0.00',
            days_1_30_kes: '0.00',
            days_31_60_kes: '3370.00',
            days_61_90_kes: '0.00',
            days_90_plus_kes: '0.00',
            disconnection_eligible: 'true',
            disconnection_reason: null,
            oldest_due_date: '2026-11-15',
          },
          {
            account_number: 'H14',
            customer_name: 'Otieno Example',
            account_status: 'ACTIVE',
            balance_kes: '1200.00',
            current_kes: '0.00',
            days_1_30_kes: '1200.00',
            days_31_60_kes: '0.00',
            days_61_90_kes: '0.00',
            days_90_plus_kes: '0.00',
            disconnection_eligible: 'false',
            disconnection_reason: 'NO_DELIVERY_PROOF_BY_12TH',
            oldest_due_date: '2026-12-15',
          },
        ],
      }
    case 'unmatched-payments':
      return {
        report,
        from: null,
        to: null,
        generated_at: generatedAt,
        columns: [
          { key: 'receipt_number', label: 'Receipt' },
          { key: 'amount_kes', label: 'Amount (KES)' },
          { key: 'account_ref', label: 'Account reference' },
          { key: 'payer_phone', label: 'Payer phone' },
          { key: 'status', label: 'Status' },
          { key: 'review_reason', label: 'Review reason' },
          { key: 'method', label: 'Method' },
          { key: 'paid_at', label: 'Received at' },
          { key: 'age_hours', label: 'Age (hours)' },
          { key: 'stale_over_48h', label: '>48h' },
        ],
        rows: [
          {
            receipt_number: 'RCPT-STALE',
            amount_kes: '3370',
            account_ref: 'H12',
            payer_phone: '+2547****0001',
            status: 'UNMATCHED',
            review_reason: 'INTENT_MISMATCH',
            method: 'STK_PUSH',
            paid_at: '2027-01-12T09:30:00+03:00',
            age_hours: '50',
            stale_over_48h: 'true',
          },
          {
            receipt_number: 'RCPT-NEW',
            amount_kes: '500',
            account_ref: 'H14',
            payer_phone: '+2547****0002',
            status: 'UNMATCHED',
            review_reason: null,
            method: 'PAYBILL',
            paid_at: '2027-01-14T09:30:00+03:00',
            age_hours: '3',
            stale_over_48h: 'false',
          },
        ],
      }
    case 'consumption-by-meter':
      return {
        report,
        from: '2027-01-01',
        to: '2027-01-31',
        generated_at: generatedAt,
        columns: [
          { key: 'meter_serial', label: 'Meter serial' },
          { key: 'account_number', label: 'Account' },
          { key: 'billing_period', label: 'Period' },
          { key: 'customer_category', label: 'Tariff category' },
          { key: 'previous_reading', label: 'Previous reading' },
          { key: 'current_reading', label: 'Current reading' },
          { key: 'consumption_m3', label: 'Consumption (m³)' },
          { key: 'billed_water_kes', label: 'Billed water (KES)' },
          { key: 'exception_flags', label: 'Exception flags' },
        ],
        rows: [
          {
            meter_serial: 'M-100',
            account_number: 'H12',
            billing_period: '2027-01',
            customer_category: 'DOMESTIC',
            previous_reading: '1250.5',
            current_reading: '1275.250',
            consumption_m3: '24.750',
            billed_water_kes: '3370.00',
            exception_flags: 'ESTIMATED|NO_ACCESS',
          },
        ],
      }
    case 'revenue-vs-collection':
      return {
        report,
        from: '2027-01-01',
        to: '2027-02-28',
        generated_at: generatedAt,
        columns: [
          { key: 'period', label: 'Period' },
          { key: 'billed_kes', label: 'Billed (KES)' },
          { key: 'collected_kes', label: 'Collected (KES)' },
          { key: 'collection_rate_pct', label: 'Collection rate %' },
          { key: 'arrears_delta_kes', label: 'Arrears delta (KES)' },
        ],
        rows: [
          {
            period: '2027-01',
            billed_kes: '10000.00',
            collected_kes: '7500.00',
            collection_rate_pct: '75.00',
            arrears_delta_kes: '2500.00',
          },
          {
            period: '2027-02',
            billed_kes: '8000.00',
            collected_kes: '8000.00',
            collection_rate_pct: '100.00',
            arrears_delta_kes: '0.00',
          },
        ],
      }
    default:
      return null
  }
}

export function reportCsv(report: string): string {
  const fixture = reportFixture(report)
  if (!fixture) return ''
  return toCsv(
    fixture.columns.map((column) => column.label),
    fixture.rows.map((row) => fixture.columns.map((column) => row[column.key] ?? '')),
  )
}
