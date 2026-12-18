// @vitest-environment jsdom
import type { Approval, BillingSettings, Customer360, Dashboard, ImportPreview, Tariff } from '@swums/api-contract'
import {
  accountExample,
  customerExample,
  ids,
  invoiceSummaryExample,
  meterExample,
  paymentExample,
  propertyExample,
  readingExample,
  tariffExample,
} from '@swums/api-contract'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { I18nProvider } from '../../src/i18n'
import { AccountImportView } from '../../src/admin/screens/account-import'
import { ApprovalsView } from '../../src/admin/screens/approvals'
import { CorrectionsView } from '../../src/admin/screens/corrections'
import { CustomersView } from '../../src/admin/screens/customers'
import { DashboardView } from '../../src/admin/screens/dashboard'
import { DeadLettersView } from '../../src/admin/screens/dead-letters'
import { MetersView } from '../../src/admin/screens/meters'
import { TariffsView } from '../../src/admin/screens/tariffs'
import { renderUi } from '../ui/render'

afterEach(() => {
  cleanup()
})

const PROPERTY = ids.property
const ACCOUNT = ids.account
const METER = ids.meter
const METER2 = ids.meter2

function dashboard(overrides: Partial<Dashboard> = {}): Dashboard {
  return {
    late_fee_block: {
      blocked: false,
      gates: [],
      last_run_at: '2027-01-16T09:00:00+03:00',
      last_outcome: 'APPLIED',
      force_run_available: true,
    },
    stale_receipts: [],
    open_dead_letters: 0,
    undismissed_unmatched: 0,
    queue_backlog: 0,
    last_heartbeat_at: '2027-01-14T12:00:00+03:00',
    ...overrides,
  }
}

function customer360(): Customer360 {
  return {
    ...customerExample,
    accounts: [accountExample],
    properties: [propertyExample],
    notifications: [],
    meters: [{ ...meterExample, account_id: ids.account, from_date: '2026-11-10', to_date: null }],
    recent_readings: [readingExample],
    invoices: [invoiceSummaryExample],
    payments: [paymentExample],
    account_balances: [{ account_id: ids.account, account_number: 'H12', balance: '3370.00' }],
    audit_entries: [],
  }
}

const draftTariff: Tariff = { ...tariffExample, status: 'DRAFT', published_by: null }

const approval: Approval = {
  id: ids.approval,
  kind: 'CREDIT_NOTE',
  subject_id: ids.note,
  summary: 'Credit note KSh 100.00 on H12',
  requested_by: 'clerk@example.com',
  requested_at: '2027-01-14T11:00:00+03:00',
  status: 'PENDING',
  decided_by: null,
  decided_at: null,
}

const settings: BillingSettings = {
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

const previewBase = {
  import_id: ids.accountImport,
  expires_at: '2027-01-14T13:00:00+03:00',
  content_sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
} satisfies Pick<ImportPreview, 'import_id' | 'expires_at' | 'content_sha256'>

describe('staff M3 screens', () => {
  it('shows an error state and a clear late-fee block with the owner force run', () => {
    const onRetry = vi.fn()
    const { unmount } = renderUi(<DashboardView phase="error" dashboard={null} outcome={null} errorMessage={null} onRefresh={() => undefined} onForce={() => undefined} onRetry={onRetry} />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()
    unmount()

    const onForce = vi.fn()
    renderUi(
      <DashboardView
        phase="ready"
        dashboard={dashboard()}
        outcome={null}
        errorMessage={null}
        onRefresh={() => undefined}
        onForce={onForce}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('No receipt has been pending')
    expect(screen.getByTestId('late-fee-block')).toHaveAttribute('data-blocked', 'false')
    expect(screen.getByText('Late fees are not blocked.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Force late-fee run' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'no' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Force run' }))
    expect(onForce).not.toHaveBeenCalled()
    expect(screen.getByText('Enter a reason of at least 3 characters.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Force late-fee run' }))
    const again = screen.getByRole('dialog')
    fireEvent.change(within(again).getByLabelText('Reason (required)'), { target: { value: 'Owner override' } })
    fireEvent.click(within(again).getByRole('button', { name: 'Force run' }))
    expect(onForce).toHaveBeenCalledWith('Owner override')
  })

  it('lists only receipts pending 48 hours or more and hides force run from non-owners', () => {
    renderUi(
      <DashboardView
        phase="ready"
        dashboard={dashboard({
          late_fee_block: {
            blocked: true,
            gates: ['OPEN_DEAD_LETTERS', 'QUEUE_BACKLOG'],
            last_run_at: null,
            last_outcome: null,
            force_run_available: false,
          },
          stale_receipts: [
            {
              notification_id: ids.notification,
              payment_id: ids.payment,
              account_number: 'H12',
              created_at: '2027-01-12T09:00:00+03:00',
              age_hours: 49,
            },
            {
              notification_id: 'e0000000-0000-4000-8000-000000000002',
              payment_id: ids.payment,
              account_number: 'H14',
              created_at: '2027-01-13T09:00:00+03:00',
              age_hours: 47,
            },
          ],
        })}
        outcome={null}
        errorMessage={null}
        onRefresh={() => undefined}
        onForce={() => undefined}
      />,
    )
    const block = screen.getByTestId('late-fee-block')
    expect(block).toHaveAttribute('data-blocked', 'true')
    expect(within(block).getByText('Open dead letters')).toBeInTheDocument()
    expect(within(block).getByText('Queue backlog')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Force late-fee run' })).not.toBeInTheDocument()
    expect(screen.getByText('Force run is limited to the system owner.')).toBeInTheDocument()
    expect(screen.getByTestId('stale-receipt')).toHaveTextContent('H12')
    expect(screen.queryByText('H14')).not.toBeInTheDocument()
  })

  it('uses the Kiswahili dashboard heading', () => {
    renderUi(
      <DashboardView phase="ready" dashboard={dashboard()} outcome={null} errorMessage={null} onRefresh={() => undefined} onForce={() => undefined} />,
      'sw-KE',
    )
    expect(screen.getByRole('heading', { name: 'Dashibodi' })).toBeInTheDocument()
  })

  it('rejects a 4-decimal meter dial and submits a 3-decimal reading', () => {
    const onCreate = vi.fn()
    renderUi(
      <MetersView phase="ready" meters={[]} errorMessage={null} onCreate={onCreate} onSwap={() => undefined} />,
    )
    const form = screen.getByRole('form', { name: 'Register a meter' })
    fireEvent.change(within(form).getByLabelText('Serial number'), { target: { value: 'TEST-MTR-0009' } })
    fireEvent.change(within(form).getByLabelText('Initial reading m³'), { target: { value: '1.0001' } })
    fireEvent.change(within(form).getByLabelText('Property id'), { target: { value: PROPERTY } })
    fireEvent.change(within(form).getByLabelText('Installation date'), { target: { value: '2026-12-01' } })
    expect(within(form).getByText('Use at most 3 decimal places.')).toBeInTheDocument()
    expect(within(form).getByRole('button', { name: 'Save meter' })).toBeDisabled()
    fireEvent.change(within(form).getByLabelText('Initial reading m³'), { target: { value: '1234.567' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save meter' }))
    expect(onCreate).toHaveBeenCalledWith({
      serial_number: 'TEST-MTR-0009',
      dial_digits: 5,
      initial_reading_m3: '1234.567',
      property_id: PROPERTY,
      installation_date: '2026-12-01',
    })
  })

  it('rejects a 4-decimal swap reading and submits both dials padded to 3 places', () => {
    const onSwap = vi.fn()
    renderUi(<MetersView phase="ready" meters={[meterExample]} errorMessage={null} onCreate={() => undefined} onSwap={onSwap} />)
    const form = screen.getByRole('form', { name: 'Meter swap' })
    fireEvent.change(within(form).getByLabelText('Account id'), { target: { value: ACCOUNT } })
    fireEvent.change(within(form).getByLabelText('Old meter id'), { target: { value: METER } })
    fireEvent.change(within(form).getByLabelText('New meter id'), { target: { value: METER2 } })
    fireEvent.change(within(form).getByLabelText('Old final reading m³'), { target: { value: '1.0001' } })
    fireEvent.change(within(form).getByLabelText('New initial reading m³'), { target: { value: '0.5' } })
    fireEvent.change(within(form).getByLabelText('Swap date'), { target: { value: '2026-12-10' } })
    expect(within(form).getByText('Use at most 3 decimal places.')).toBeInTheDocument()
    expect(within(form).getByRole('button', { name: 'Record swap' })).toBeDisabled()
    fireEvent.change(within(form).getByLabelText('Old final reading m³'), { target: { value: '1500.000' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record swap' }))
    expect(onSwap).toHaveBeenCalledWith({
      account_id: ACCOUNT,
      old_meter_id: METER,
      new_meter_id: METER2,
      old_final_reading_m3: '1500.000',
      new_initial_reading_m3: '0.500',
      swap_date: '2026-12-10',
    })
  })

  it('blocks the drafter from publishing when a second admin exists', () => {
    const onPublish = vi.fn()
    const { rerender } = render(
      <I18nProvider>
        <TariffsView
          phase="ready"
          tariffs={[draftTariff]}
          settings={settings}
          meEmail="clerk@example.com"
          adminCount={2}
          draftedBy={{ [ids.tariff]: 'clerk@example.com' }}
          sameApproverIds={[]}
          errorMessage={null}
          onPublish={onPublish}
          onSaveSettings={() => undefined}
        />
      </I18nProvider>,
    )
    expect(screen.getByTestId('approval-mode')).toHaveTextContent('different admin')
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled()
    rerender(
      <I18nProvider>
        <TariffsView
          phase="ready"
          tariffs={[draftTariff]}
          settings={null}
          meEmail="clerk@example.com"
          adminCount={1}
          draftedBy={{ [ids.tariff]: 'clerk@example.com' }}
          sameApproverIds={[]}
          errorMessage={null}
          onPublish={onPublish}
          onSaveSettings={() => undefined}
        />
      </I18nProvider>,
    )
    expect(screen.getByRole('button', { name: 'Publish' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    expect(onPublish).toHaveBeenCalledWith(ids.tariff)
  })

  it('stops the requester approving their own item and still allows reject', () => {
    const onDecide = vi.fn()
    renderUi(
      <ApprovalsView
        phase="ready"
        approvals={[approval]}
        status="PENDING"
        meEmail="clerk@example.com"
        adminCount={2}
        blockedIds={[]}
        errorMessage={null}
        onStatus={() => undefined}
        onDecide={onDecide}
      />,
    )
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    expect(screen.getByTestId('approval-mode')).toHaveTextContent('Another admin must approve')
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'Not this period' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    expect(onDecide).toHaveBeenCalledWith(ids.approval, 'REJECT', 'Not this period')
  })

  it('records data-rights requests and shows 3-decimal meter readings', () => {
    const onDataRights = vi.fn()
    const { rerender } = render(
      <I18nProvider>
        <CustomersView
          phase="ready"
          customers={[customerExample]}
          customer={customer360()}
          detailError={null}
          ledger={[]}
          ledgerAccountId={null}
          rightsResult={null}
          errorMessage={null}
          onSearch={() => undefined}
          onOpen={() => undefined}
          onLedger={() => undefined}
          onDataRights={onDataRights}
        />
      </I18nProvider>,
    )
    expect(screen.getByText('1200.000')).toBeInTheDocument()
    expect(screen.getByText('1250.000')).toBeInTheDocument()
    expect(screen.getByText('KSh 3,370.00')).toBeInTheDocument()
    const form = screen.getByRole('form', { name: 'Data-rights request' })
    fireEvent.change(within(form).getByLabelText('Reason'), { target: { value: 'no' } })
    expect(within(form).getByRole('button', { name: 'Record request' })).toBeDisabled()
    fireEvent.change(within(form).getByLabelText('Reason'), { target: { value: 'Resident asked at the office' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record request' }))
    expect(onDataRights).toHaveBeenCalledWith({
      kind: 'ACCESS',
      reason: 'Resident asked at the office',
      correction: undefined,
    })
    fireEvent.change(within(form).getByLabelText('Request kind'), { target: { value: 'CORRECTION' } })
    fireEvent.change(within(form).getByLabelText('Field to correct'), { target: { value: 'phone' } })
    fireEvent.change(within(form).getByLabelText('Corrected value'), { target: { value: '+254700000009' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record request' }))
    expect(onDataRights).toHaveBeenLastCalledWith({
      kind: 'CORRECTION',
      reason: 'Resident asked at the office',
      correction: { phone: '+254700000009' },
    })
    rerender(
      <I18nProvider>
        <CustomersView
          phase="ready"
          customers={[customerExample]}
          customer={customer360()}
          detailError={null}
          ledger={[]}
          ledgerAccountId={null}
          rightsResult={{
            request_id: 'f8000000-0000-4000-8000-000000000001',
            kind: 'ACCESS',
            export: { name: 'Test Resident A' },
          }}
          errorMessage={null}
          onSearch={() => undefined}
          onOpen={() => undefined}
          onLedger={() => undefined}
          onDataRights={onDataRights}
        />
      </I18nProvider>,
    )
    expect(screen.getByLabelText('Access export').textContent).toContain('"name": "Test Resident A"')
  })

  it('submits a credit note in 2-decimal shillings and shows the pending approval', () => {
    const onCredit = vi.fn()
    const { rerender } = render(
      <I18nProvider>
        <CorrectionsView
          phase="ready"
          accounts={[accountExample]}
          payments={[paymentExample]}
          lateFees={[]}
          result={null}
          errorMessage={null}
          onCredit={onCredit}
          onDebit={() => undefined}
          onCorrection={() => undefined}
          onWaive={() => undefined}
        />
      </I18nProvider>,
    )
    fireEvent.change(screen.getByLabelText('Amount KSh'), { target: { value: '100.555' } })
    expect(screen.getByText('Enter shillings with at most 2 decimal places.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Amount KSh'), { target: { value: '100.5' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Billing error on the sample' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit correction' }))
    expect(onCredit).toHaveBeenCalledWith({
      accountId: ids.account,
      amount_kes: '100.50',
      reason: 'Billing error on the sample',
      original_invoice_id: undefined,
    })
    rerender(
      <I18nProvider>
        <CorrectionsView
          phase="ready"
          accounts={[accountExample]}
          payments={[paymentExample]}
          lateFees={[]}
          result={{ type: 'note', approval_status: 'PENDING' }}
          errorMessage={null}
          onCredit={onCredit}
          onDebit={() => undefined}
          onCorrection={() => undefined}
          onWaive={() => undefined}
        />
      </I18nProvider>,
    )
    expect(screen.getByText('Recorded. It waits for a second approver.')).toBeInTheDocument()
  })

  it('blocks a 4-decimal import locally and confirms a clean 3-decimal batch', () => {
    const onPreview = vi.fn()
    const onConfirm = vi.fn()
    const bad = 'account_number,opening_reading_m3\nH12,1.0001\n'
    const good = 'account_number,address,opening_reading_m3\nH12,"House H12, Example Estate",1200.500\n'
    const { rerender } = render(
      <I18nProvider>
        <AccountImportView
          preview={null}
          previewedCsv={null}
          result={null}
          errorMessage={null}
          onDownload={() => undefined}
          onPreview={onPreview}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    )
    fireEvent.change(screen.getByLabelText('Account CSV'), { target: { value: bad } })
    fireEvent.click(screen.getByRole('button', { name: 'Preview dry-run' }))
    expect(onPreview).not.toHaveBeenCalled()
    expect(screen.getByText(/Starting readings allow at most 3 decimal places/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Account CSV'), { target: { value: good } })
    fireEvent.click(screen.getByRole('button', { name: 'Preview dry-run' }))
    expect(onPreview).toHaveBeenCalledWith(good)
    expect(screen.getByRole('button', { name: 'Confirm import' })).toBeDisabled()

    const dirty: ImportPreview = {
      ...previewBase,
      valid_count: 48,
      error_count: 2,
      rows: [{ row_no: 2, key: null, errors: ['account_number is required'] }],
    }
    rerender(
      <I18nProvider>
        <AccountImportView
          preview={dirty}
          previewedCsv={good}
          result={null}
          errorMessage={null}
          onDownload={() => undefined}
          onPreview={onPreview}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    )
    expect(screen.getByRole('button', { name: 'Confirm import' })).toBeDisabled()

    const clean: ImportPreview = {
      ...previewBase,
      valid_count: 50,
      error_count: 0,
      rows: [
        {
          row_no: 1,
          key: 'H12',
          errors: [],
          normalized: { account_number: 'H12', opening_reading_m3: '1200.567', opening_balance_kes: '1500.00' },
        },
      ],
      totals: {
        debit_opening_balance_kes: '1500.00',
        credit_opening_balance_kes: '0.00',
        net_opening_balance_kes: '1500.00',
      },
    }
    rerender(
      <I18nProvider>
        <AccountImportView
          preview={clean}
          previewedCsv={good}
          result={null}
          errorMessage={null}
          onDownload={() => undefined}
          onPreview={onPreview}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    )
    expect(screen.getByTestId('reading-1')).toHaveTextContent('1200.567')
    expect(screen.getAllByText('KSh 1,500.00').length).toBeGreaterThan(0)
    expect(screen.getByText(/OPENING_BALANCE/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm import' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm import' }))
    expect(onConfirm).toHaveBeenCalledOnce()
  })

  it('asks for a longer reason before dismissing a dead letter', () => {
    const onDismiss = vi.fn()
    renderUi(
      <DeadLettersView
        phase="error"
        letters={[]}
        errorMessage={null}
        onReplay={() => undefined}
        onDismiss={onDismiss}
        onRetry={() => undefined}
      />,
    )
    expect(screen.getByRole('alert')).toBeInTheDocument()
    cleanup()
    renderUi(
      <DeadLettersView
        phase="ready"
        letters={[
          {
            key: 'dead-letter/mpesa-inbox/2027-01-14/QAB1C2D3E4.json',
            queue: 'mpesa-inbox',
            dead_lettered_on: '2027-01-14',
            size_bytes: 1024,
            handled: null,
          },
        ]}
        errorMessage={null}
        onReplay={() => undefined}
        onDismiss={onDismiss}
      />,
    )
    expect(screen.getByText(/R2 dead-letter store/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'no' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).not.toHaveBeenCalled()
    expect(screen.getByText('Enter a reason of at least 3 characters.')).toBeInTheDocument()
  })
})
