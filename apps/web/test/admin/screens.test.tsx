// @vitest-environment jsdom
import type { BillingRun, Notification, Payment, Reading } from '@swums/api-contract'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { BillingRunView, type BillingRunViewProps } from '../../src/admin/screens/billing-run'
import { NotificationsView } from '../../src/admin/screens/notifications'
import { ReadingsView } from '../../src/admin/screens/readings'
import { ReconciliationView } from '../../src/admin/screens/reconciliation'
import { parseStatementCsv } from '../../src/admin/rules'
import { renderUi } from '../ui/render'

afterEach(() => {
  cleanup()
})

const NOW = new Date('2026-12-17T12:00:00+03:00')

function billingRun(status: BillingRun['status']): BillingRun {
  return {
    id: '80000000-0000-4000-8000-000000000001',
    billing_period: '2026-12',
    status,
    initiated_by: 'clerk@example.com',
    approved_by: null,
    created_at: '2027-01-01T06:00:00+03:00',
    posted_at: null,
    dump_override_reason: null,
    counts: { ok: 48, skipped_needs_reading: 2, error: 0 },
  }
}

function billingProps(overrides: Partial<BillingRunViewProps> = {}): BillingRunViewProps {
  return {
    phase: 'ready',
    run: billingRun('CALCULATED'),
    rows: [
      {
        key: '20000000-0000-4000-8000-000000000001',
        account: 'H12',
        invoice: 'TEST-2026-12-0001',
        amount: '3370',
        status: 'OK',
        note: '',
      },
    ],
    meEmail: 'clerk@example.com',
    adminCount: 1,
    verifiedDumpAt: '2026-12-17T11:00:00+03:00',
    now: NOW,
    onCreate: () => undefined,
    onCalculate: () => undefined,
    onRecalculate: () => undefined,
    onApprove: () => undefined,
    onPost: () => undefined,
    onDispatch: () => undefined,
    onCancel: () => undefined,
    ...overrides,
  }
}

function reading(overrides: Partial<Reading> & Pick<Reading, 'id'>): Reading {
  return {
    meter_id: '40000000-0000-4000-8000-000000000001',
    reading_value: '1250.000',
    reading_date: '2026-12-25',
    round_date: '2026-12-25',
    consumption_m3: '25.000',
    status: 'PENDING',
    source: 'FIELD_APP',
    exception_code: 'NONE',
    flags: [],
    client_reading_id: null,
    captured_at_device: null,
    received_at_server: '2026-12-25T18:02:11+03:00',
    photo_ref: null,
    ...overrides,
  }
}

function payment(overrides: Partial<Payment> & Pick<Payment, 'id' | 'method'>): Payment {
  return {
    account_id: '20000000-0000-4000-8000-000000000001',
    amount_kes: '3370',
    transaction_ref: 'TX1',
    bill_ref: 'H12',
    paid_at: '2027-01-14T09:30:00+03:00',
    status: 'CONFIRMED',
    review_reason: null,
    entered_by: null,
    dismissed_at: null,
    dismissed_by: null,
    dismiss_reason: null,
    ...overrides,
  }
}

function notice(overrides: Partial<Notification> & Pick<Notification, 'id' | 'status'>): Notification {
  return {
    account_id: '20000000-0000-4000-8000-000000000001',
    period: '2026-12',
    kind: 'BILL',
    channel: 'SMS',
    provider_message_id: null,
    provider_status_code: null,
    dlr_status: null,
    dlr_failure_reason: null,
    delivered_at: null,
    cost: null,
    recorded_by: null,
    recorded_at: null,
    created_at: '2027-01-01T10:01:00+03:00',
    ...overrides,
  }
}

describe('billing run stepper', () => {
  it('shows loading, error, and empty states', () => {
    const { unmount } = renderUi(<BillingRunView {...billingProps({ phase: 'loading', run: null })} />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    unmount()

    const onRetry = vi.fn()
    renderUi(<BillingRunView {...billingProps({ phase: 'error', run: null, onRetry })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()
    cleanup()

    const onCreate = vi.fn()
    renderUi(<BillingRunView {...billingProps({ phase: 'empty', run: null, onCreate })} />)
    fireEvent.change(screen.getByLabelText('Billing period'), { target: { value: '2026-13' } })
    expect(screen.getByRole('button', { name: 'Create draft' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Billing period'), { target: { value: '2026-12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create draft' }))
    expect(onCreate).toHaveBeenCalledWith('2026-12')
  })

  it('formats the account preview in KSh and explains single or multi approval', () => {
    const { unmount } = renderUi(<BillingRunView {...billingProps()} />)
    expect(screen.getAllByText('KSh 3,370').length).toBeGreaterThan(0)
    expect(screen.getByTestId('approval-mode')).toHaveTextContent('Only one admin')
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
    unmount()

    renderUi(<BillingRunView {...billingProps({ adminCount: 2 })} />)
    expect(screen.getByTestId('approval-mode')).toHaveTextContent('Another admin must approve')
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    cleanup()

    renderUi(<BillingRunView {...billingProps({ adminCount: 2, meEmail: 'owner@example.com' })} />)
    expect(screen.getByTestId('approval-mode')).toHaveTextContent('you can approve')
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
  })

  it('requires a reason before an audited dump-gate override', () => {
    const onPost = vi.fn()
    renderUi(
      <BillingRunView
        {...billingProps({
          run: billingRun('APPROVED'),
          verifiedDumpAt: '2026-12-17T09:00:00+03:00',
          onPost,
        })}
      />,
    )
    expect(screen.getByRole('button', { name: 'Post bills' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Override with reason' }))
    const dialog = screen.getByRole('dialog', { name: 'Post without a fresh backup?' })
    const confirm = within(dialog).getByRole('button', { name: 'Override and post' })
    expect(confirm).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: '   ' } })
    expect(confirm).toBeDisabled()
    expect(onPost).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'Backup host was down' } })
    fireEvent.click(confirm)
    expect(onPost).toHaveBeenCalledOnce()
    expect(onPost).toHaveBeenCalledWith('Backup host was down')
  })

  it('posts without an override when the dump is inside 2 hours', () => {
    const onPost = vi.fn()
    renderUi(
      <BillingRunView
        {...billingProps({
          run: billingRun('APPROVED'),
          verifiedDumpAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString(),
          onPost,
        })}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Override with reason' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Post bills' }))
    expect(onPost).toHaveBeenCalledWith(null)
  })

  it('switches the billing copy to Kiswahili', () => {
    renderUi(<BillingRunView {...billingProps({ phase: 'empty', run: null })} />, 'sw-KE')
    expect(screen.getByRole('heading', { name: 'Mzunguko wa bili' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unda rasimu' })).toBeInTheDocument()
  })
})

describe('reading review', () => {
  const rows = [
    reading({ id: '50000000-0000-4000-8000-000000000001', reading_value: '12.5', consumption_m3: '1' }),
    reading({
      id: '50000000-0000-4000-8000-000000000002',
      reading_value: '9999.000',
      consumption_m3: '0.000',
      exception_code: 'ROLLOVER_SUSPECTED',
    }),
    reading({
      id: '50000000-0000-4000-8000-000000000003',
      reading_value: '10.000',
      consumption_m3: null,
      exception_code: 'NEGATIVE',
    }),
    reading({
      id: '50000000-0000-4000-8000-000000000004',
      reading_value: '8.000',
      exception_code: 'DUPLICATE',
      flags: ['CLOCK_SKEW'],
    }),
    reading({
      id: '50000000-0000-4000-8000-000000000005',
      reading_value: null,
      consumption_m3: null,
      exception_code: 'NO_ACCESS',
    }),
  ]

  it('shows 3-decimal volumes, exception flags, and a conflict badge', () => {
    renderUi(<ReadingsView phase="ready" readings={rows} onReview={() => undefined} />)
    expect(screen.getByText('12.500')).toBeInTheDocument()
    expect(screen.getByText('1.000')).toBeInTheDocument()
    expect(screen.getAllByText('Rollover').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Negative').length).toBeGreaterThan(0)
    expect(document.querySelector('[data-status="CONFLICT"]')).toBeTruthy()
    expect(screen.getByText(/Clock skew/)).toBeInTheDocument()
    expect(screen.getByText('No access')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Rollover' }))
    expect(screen.getByText('9999.000')).toBeInTheDocument()
    expect(screen.queryByText('12.500')).not.toBeInTheDocument()
  })

  it('approves and requests a reread only with a reason', () => {
    const onReview = vi.fn()
    renderUi(<ReadingsView phase="ready" readings={rows} onReview={onReview} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]!)
    const approve = screen.getByRole('dialog', { name: 'Approve this reading?' })
    expect(within(approve).getByRole('button', { name: 'Approve' })).toBeDisabled()
    fireEvent.change(within(approve).getByLabelText('Reason (required)'), { target: { value: 'Photo matches the dial' } })
    fireEvent.click(within(approve).getByRole('button', { name: 'Approve' }))
    expect(onReview).toHaveBeenCalledWith('50000000-0000-4000-8000-000000000001', 'APPROVE', 'Photo matches the dial')

    fireEvent.click(screen.getAllByRole('button', { name: 'Request reread' })[0]!)
    const reread = screen.getByRole('dialog', { name: 'Request a reread?' })
    fireEvent.change(within(reread).getByLabelText('Reason (required)'), { target: { value: 'Dial is hard to read' } })
    fireEvent.click(within(reread).getByRole('button', { name: 'Request reread' }))
    expect(onReview).toHaveBeenCalledWith('50000000-0000-4000-8000-000000000001', 'REQUEST_REREAD', 'Dial is hard to read')
  })
})

describe('statement reconciliation', () => {
  const csv = [
    'method,transaction_ref,amount,paid_at',
    'PAYBILL,TX1,3370,2027-01-14',
    'CASH,TXC,100,2027-01-14',
    'BANK,TXB,200,2027-01-14',
    'TILL,TXT,300,2027-01-14',
    'STK_PUSH,TXS,500,2027-01-14',
  ].join('\n')

  it('previews Paybill and STK only and shows covered_through', () => {
    const preview = parseStatementCsv(csv)
    renderUi(
      <ReconciliationView
        phase="ready"
        payments={[]}
        differences={[
          { side: 'STATEMENT_ONLY', transaction_ref: 'TX1', amount_kes: '3370', paid_at: '2027-01-14T09:30:00+03:00', method: 'PAYBILL', payment_id: null },
          { side: 'STATEMENT_ONLY', transaction_ref: 'TXC', amount_kes: '100', paid_at: '2027-01-14T09:30:00+03:00', method: 'CASH', payment_id: null },
          { side: 'STATEMENT_ONLY', transaction_ref: 'TXB', amount_kes: '200', paid_at: '2027-01-14T09:30:00+03:00', method: 'BANK', payment_id: null },
          { side: 'STATEMENT_ONLY', transaction_ref: 'TXT', amount_kes: '300', paid_at: '2027-01-14T09:30:00+03:00', method: 'TILL', payment_id: null },
        ]}
        statement={{
          id: 'f3000000-0000-4000-8000-000000000001',
          imported_at: '2027-01-15T08:00:00+03:00',
          imported_by: 'clerk@example.com',
          covered_through: '2027-01-15',
          row_count: 2,
          difference_count: 1,
        }}
        preview={preview}
        coveredThrough="2027-01-15"
        onCoveredThrough={() => undefined}
        onFile={() => undefined}
        onImport={() => undefined}
      />,
    )
    expect(screen.getByTestId('preview-TX1')).toBeInTheDocument()
    expect(screen.getByTestId('preview-TXS')).toBeInTheDocument()
    expect(screen.queryByTestId('preview-TXC')).not.toBeInTheDocument()
    expect(screen.queryByTestId('preview-TXB')).not.toBeInTheDocument()
    expect(screen.queryByTestId('preview-TXT')).not.toBeInTheDocument()
    expect(screen.getByTestId('difference-TX1')).toBeInTheDocument()
    expect(screen.queryByTestId('difference-TXC')).not.toBeInTheDocument()
    expect(screen.queryByTestId('difference-TXB')).not.toBeInTheDocument()
    expect(screen.queryByTestId('difference-TXT')).not.toBeInTheDocument()
    expect(screen.getAllByText(/15 Jan 2027|Jan 15, 2027/).length).toBeGreaterThan(0)
  })

  it('paints a green badge only on a statement-matched Paybill or STK payment', () => {
    renderUi(
      <ReconciliationView
        phase="ready"
        payments={[
          payment({ id: '70000000-0000-4000-8000-000000000001', method: 'PAYBILL', transaction_ref: 'TX-OK', amount_kes: '3370' }),
          payment({ id: '70000000-0000-4000-8000-000000000002', method: 'PAYBILL', transaction_ref: 'TX-DIFF', amount_kes: '1000' }),
          payment({ id: '70000000-0000-4000-8000-000000000003', method: 'CASH', transaction_ref: 'TXC', amount_kes: '100' }),
          payment({ id: '70000000-0000-4000-8000-000000000004', method: 'STK_PUSH', transaction_ref: 'TXS', amount_kes: '500' }),
          payment({ id: '70000000-0000-4000-8000-000000000005', method: 'BANK', transaction_ref: 'TXB', amount_kes: '200' }),
          payment({ id: '70000000-0000-4000-8000-000000000006', method: 'TILL', transaction_ref: 'TXT', amount_kes: '300' }),
        ]}
        differences={[
          { side: 'PAYMENT_ONLY', transaction_ref: 'TX-DIFF', amount_kes: '1000', paid_at: '2027-01-14T09:30:00+03:00', method: 'PAYBILL', payment_id: null },
        ]}
        statement={{
          id: 'f3000000-0000-4000-8000-000000000001',
          imported_at: '2027-01-15T08:00:00+03:00',
          imported_by: 'clerk@example.com',
          covered_through: '2027-01-15',
          row_count: 2,
          difference_count: 1,
        }}
        preview={[]}
        coveredThrough="2027-01-15"
        onCoveredThrough={() => undefined}
        onFile={() => undefined}
        onImport={() => undefined}
      />,
    )
    const reconciled = screen.getAllByTestId('status-badge').filter((badge) => badge.getAttribute('data-status') === 'RECONCILED')
    expect(reconciled).toHaveLength(2)
    for (const badge of reconciled) expect(badge.className).toContain('bg-paid-bg')
    const unmatched = screen.getAllByTestId('status-badge').filter((badge) => badge.getAttribute('data-status') === 'NOT_RECONCILED')
    expect(unmatched).toHaveLength(2)
    for (const badge of unmatched) expect(badge.className).not.toContain('bg-paid-bg')
    expect(screen.queryByText('TXC')).not.toBeInTheDocument()
    expect(screen.queryByText('TXB')).not.toBeInTheDocument()
    expect(screen.queryByText('TXT')).not.toBeInTheDocument()
  })
})

describe('notification log', () => {
  const notices = [
    notice({
      id: 'e0000000-0000-4000-8000-000000000001',
      account_id: '20000000-0000-4000-8000-000000000001',
      status: 'SENT',
      dlr_status: 'Success',
      delivered_at: '2027-01-01T10:05:00+03:00',
    }),
    notice({
      id: 'e0000000-0000-4000-8000-000000000002',
      account_id: '20000000-0000-4000-8000-000000000002',
      status: 'FAILED',
      dlr_status: 'Failed',
      kind: 'REMINDER_12',
    }),
  ]

  it('filters by delivery status and exports the visible rows', () => {
    const onExportCsv = vi.fn()
    renderUi(<NotificationsView phase="ready" notices={notices} onExportCsv={onExportCsv} onRecord={() => undefined} />)
    expect(screen.getByText(/10:05/)).toBeInTheDocument()
    expect(document.querySelector('[data-status="DELIVERED"]')).toBeTruthy()
    expect(document.querySelector('[data-status="FAILED"]')).toBeTruthy()

    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'FAILED' } })
    const table = screen.getByRole('table')
    expect(within(table).queryByText('20000000-0000-4000-8000-000000000001')).not.toBeInTheDocument()
    expect(within(table).getByText('20000000-0000-4000-8000-000000000002')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }))
    expect(onExportCsv).toHaveBeenCalledOnce()
    const csv = String(onExportCsv.mock.calls[0]?.[0])
    expect(csv).toContain('FAILED')
    expect(csv).toContain('20000000-0000-4000-8000-000000000002')
    expect(csv).not.toContain('20000000-0000-4000-8000-000000000001')
    expect(csv).not.toContain('DELIVERED')
  })

  it('records a manual notice without a back-dated timestamp', () => {
    const onRecord = vi.fn()
    const { container } = renderUi(<NotificationsView phase="ready" notices={notices} onRecord={onRecord} />)
    expect(container.querySelector('input[type="date"]')).toBeNull()
    expect(screen.getByText(/cannot be back-dated/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: '20000000-0000-4000-8000-000000000002' }))
    fireEvent.click(screen.getByRole('button', { name: 'Record notice' }))
    expect(onRecord).toHaveBeenCalledOnce()
    const payload = onRecord.mock.calls[0]?.[0] as Record<string, unknown>
    expect(payload).toEqual({
      account_ids: ['20000000-0000-4000-8000-000000000002'],
      kind: 'BILL',
      period: '2026-12',
    })
    expect(payload).not.toHaveProperty('recorded_at')
    expect(payload).not.toHaveProperty('delivered_at')
  })
})
