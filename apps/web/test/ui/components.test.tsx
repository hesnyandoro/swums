// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { SAMPLE_INSTANT, formatNairobi } from '../../src/i18n'
import { uiMessages } from '../../src/ui/messages'
import {
  Alert,
  BADGE_STATUSES,
  Banner,
  BillingRunStepper,
  Button,
  ConfirmDialog,
  DataTable,
  DateTime,
  EmptyState,
  ErrorState,
  LoadingState,
  Money,
  NumericInput,
  OtpInput,
  PhotoCapture,
  Select,
  Skeleton,
  StatusBadge,
  SyncBar,
  TextInput,
  Toast,
  type BadgeStatus,
  type OutboxLabelState,
} from '../../src/ui'
import { renderUi } from './render'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const REQUIRED_STATUSES = [
  'PENDING',
  'REREAD_REQUESTED',
  'SUPERSEDED',
  'CONFLICT',
  'UNMATCHED',
  'REVERSED',
  'QUEUED',
  'SENT',
  'DELIVERED',
  'FAILED',
  'SENDING',
  'PAID',
  'OVERDUE',
  'PARTIAL',
  'UNPAID',
  'APPROVED',
  'REJECTED',
] as const satisfies readonly BadgeStatus[]

describe('status badges', () => {
  it('renders an icon and text for every required status', () => {
    for (const status of REQUIRED_STATUSES) {
      cleanup()
      renderUi(<StatusBadge status={status} />)
      const badge = screen.getByTestId('status-badge')
      expect(badge.querySelector('svg'), status).not.toBeNull()
      expect(badge).toHaveTextContent(uiMessages['en-KE'][BADGE_STATUSES[status].label])
      expect(badge.className).toMatch(/bg-(paid|overdue|pending|failed|partial|neutral)-bg/)
      expect(badge.className).toMatch(/text-(paid|overdue|pending|failed|partial|neutral)-fg/)
    }
  })

  it('uses the design-system reader phrases and Swahili copy, never colour alone', () => {
    renderUi(<StatusBadge status="QUEUED" />)
    expect(screen.getByText('Saved on phone')).toBeInTheDocument()
    cleanup()
    renderUi(<StatusBadge status="CONFLICT" />)
    expect(screen.getByText('Sent to office')).toBeInTheDocument()
    cleanup()
    renderUi(<StatusBadge status="FIX_NEEDED" />)
    expect(screen.getByText('Fix needed')).toBeInTheDocument()
    cleanup()
    renderUi(<StatusBadge status="PAID" />, 'sw-KE')
    const badge = screen.getByTestId('status-badge')
    expect(badge.querySelector('svg')).not.toBeNull()
    expect(badge).toHaveTextContent('Imelipwa')
  })
})

describe('buttons and fields', () => {
  it('meets the tap target and exposes loading, disabled, and variant states', () => {
    renderUi(
      <>
        <Button>Save</Button>
        <Button variant="field">Field</Button>
        <Button variant="secondary">Cancel</Button>
        <Button variant="danger">Reverse</Button>
        <Button variant="ghost">Skip</Button>
        <Button size="lg">Large</Button>
        <Button disabled>Off</Button>
        <Button loading>Wait</Button>
      </>,
    )
    for (const name of ['Save', 'Field', 'Cancel', 'Reverse', 'Skip']) {
      expect(screen.getByRole('button', { name })).toHaveClass('min-h-tap')
    }
    expect(screen.getByRole('button', { name: 'Large' })).toHaveClass('min-h-14')
    expect(screen.getByRole('button', { name: 'Field' })).toHaveClass('bg-primary-field')
    expect(screen.getByRole('button', { name: 'Off' })).toBeDisabled()
    const loading = screen.getByRole('button', { name: /Wait/ })
    expect(loading).toBeDisabled()
    expect(loading).toHaveAttribute('aria-busy', 'true')
    expect(loading).toHaveTextContent('Working')
  })

  it('wires helper and error text to the text, numeric, and select inputs', () => {
    renderUi(
      <>
        <TextInput label="Account" value="" onChange={() => undefined} helper="Hint" error="Enter the account number" />
        <NumericInput label="Meter reading" value="12" onChange={() => undefined} variant="meter" suffix="m³" />
        <Select
          label="Status"
          value="PAID"
          onChange={() => undefined}
          error="Choose a status"
          options={[{ value: 'PAID', label: 'Paid' }]}
        />
      </>,
    )
    const account = screen.getByRole('textbox', { name: 'Account' })
    expect(account).toHaveAttribute('aria-invalid', 'true')
    const described = account.getAttribute('aria-describedby')?.split(' ') ?? []
    expect(described.length).toBeGreaterThan(0)
    expect(described.some((id) => document.getElementById(id)?.textContent === 'Enter the account number')).toBe(true)
    const reading = screen.getByRole('textbox', { name: 'Meter reading' })
    expect(reading).toHaveClass('reading-digits')
    expect(reading).toHaveClass('tabular-nums')
    const status = screen.getByRole('combobox', { name: 'Status' })
    expect(status).toHaveAttribute('aria-invalid', 'true')
    expect(status).toHaveClass('min-h-tap')
    expect(status).toHaveAttribute('aria-describedby')
  })
})

function OtpHarness({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial)
  return <OtpInput value={value} onChange={setValue} />
}

describe('OTP input', () => {
  it('fills every slot from a pasted code and advertises one-time-code', () => {
    renderUi(<OtpHarness />)
    const first = screen.getByRole('textbox', { name: 'Digit 1' })
    expect(first).toHaveAttribute('autocomplete', 'one-time-code')
    expect(screen.getByRole('textbox', { name: 'Digit 6' })).toHaveAttribute('autocomplete', 'one-time-code')
    fireEvent.paste(first, { clipboardData: { getData: () => '12 34-56' } })
    expect(screen.getByRole('textbox', { name: 'Digit 1' })).toHaveValue('1')
    expect(screen.getByRole('textbox', { name: 'Digit 2' })).toHaveValue('2')
    expect(screen.getByRole('textbox', { name: 'Digit 3' })).toHaveValue('3')
    expect(screen.getByRole('textbox', { name: 'Digit 4' })).toHaveValue('4')
    expect(screen.getByRole('textbox', { name: 'Digit 5' })).toHaveValue('5')
    expect(screen.getByRole('textbox', { name: 'Digit 6' })).toHaveValue('6')
  })
})

interface Row {
  id: string
  account: string
  name: string
  amount: number
}

const TABLE_ROWS: Row[] = [
  { id: '1', account: 'H12', name: 'A, "B"', amount: 10 },
  { id: '2', account: 'H14', name: 'Otieno', amount: 2 },
]

function SampleTable({
  loading = false,
  onExportCsv,
}: {
  loading?: boolean
  onExportCsv?: (csv: string, filename: string) => void
}) {
  return (
    <DataTable
      rows={TABLE_ROWS}
      loading={loading}
      filename="readings.csv"
      getRowKey={(row) => row.id}
      onExportCsv={onExportCsv}
      filters={[
        {
          id: 'account',
          label: 'Account',
          options: [
            { value: 'all', label: 'All' },
            { value: 'H12', label: 'H12' },
          ],
          match: (row, value) => value === 'all' || row.account === value,
        },
      ]}
      columns={[
        { id: 'account', header: 'Account', cell: (row) => row.account, text: (row) => row.account },
        { id: 'name', header: 'Name', cell: (row) => row.name, text: (row) => row.name },
        {
          id: 'amount',
          header: 'Amount',
          align: 'end',
          cell: (row) => String(row.amount),
          text: (row) => String(row.amount),
          sortValue: (row) => row.amount,
        },
      ]}
    />
  )
}

describe('data table', () => {
  it('filters rows from the search box and the filter bar', () => {
    renderUi(<SampleTable />)
    expect(screen.getByRole('cell', { name: 'Otieno' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'otieno' } })
    expect(screen.queryByRole('cell', { name: 'H12' })).not.toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'Otieno' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: '' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Account' }), { target: { value: 'H12' } })
    expect(screen.getByRole('cell', { name: 'H12' })).toBeInTheDocument()
    expect(screen.queryByRole('cell', { name: 'Otieno' })).not.toBeInTheDocument()
  })

  it('sorts numeric columns and exports the visible rows with escaped CSV', () => {
    const onExportCsv = vi.fn()
    renderUi(<SampleTable onExportCsv={onExportCsv} />)
    fireEvent.click(screen.getByRole('button', { name: 'Amount' }))
    const amounts = screen.getAllByRole('cell').map((cell) => cell.textContent)
    expect(amounts).toEqual(['H14', 'Otieno', '2', 'H12', 'A, "B"', '10'])
    fireEvent.click(screen.getByRole('button', { name: /Download CSV/ }))
    expect(onExportCsv).toHaveBeenCalledWith(
      'Account,Name,Amount\r\nH14,Otieno,2\r\nH12,"A, ""B""",10',
      'readings.csv',
    )
  })

  it('shows loading and empty states and can trigger a file download', () => {
    const { unmount } = renderUi(<SampleTable loading />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(screen.queryByRole('cell')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Download CSV/ })).toBeDisabled()
    unmount()

    renderUi(<SampleTable />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'missing' } })
    expect(screen.getByRole('status')).toHaveTextContent('Nothing to show')

    const createObjectURL = vi.fn(() => 'blob:csv')
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    cleanup()
    renderUi(<SampleTable />)
    fireEvent.click(screen.getByRole('button', { name: /Download CSV/ }))
    expect(createObjectURL).toHaveBeenCalled()
  })
})

describe('confirm dialog', () => {
  it('blocks confirmation until a non-empty reason is entered, then submits the trimmed reason', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    renderUi(<ConfirmDialog onConfirm={onConfirm} onCancel={onCancel} />)
    const reason = screen.getByRole('textbox', { name: /Reason/ })
    expect(reason).toHaveFocus()
    const confirm = screen.getByRole('button', { name: 'Confirm' })
    expect(confirm).toBeDisabled()
    fireEvent.change(reason, { target: { value: '   ' } })
    expect(confirm).toBeDisabled()
    fireEvent.submit(reason.closest('form') as HTMLFormElement)
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.change(reason, { target: { value: '  late fee  ' } })
    expect(confirm).toBeEnabled()
    fireEvent.click(confirm)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith('late fee')
  })

  it('closes on Escape without confirming', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    renderUi(<ConfirmDialog onConfirm={onConfirm} onCancel={onCancel} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalled()
    expect(onConfirm).not.toHaveBeenCalled()
  })
})

describe('money, dates, stepper, and live regions', () => {
  it('formats shillings and Nairobi time in both locales', () => {
    const { unmount } = renderUi(
      <>
        <Money amount={3370} />
        <Money amount="720.14" fractionDigits={2} />
        <DateTime value={SAMPLE_INSTANT} />
      </>,
    )
    expect(screen.getByText('KSh 3,370')).toHaveClass('tabular-nums')
    expect(screen.getByText('KSh 720.14')).toHaveClass('tabular-nums')
    expect(screen.getByText(formatNairobi(SAMPLE_INSTANT, 'en-KE'))).toBeInTheDocument()
    unmount()

    renderUi(
      <>
        <Money amount={3370} />
        <DateTime value={SAMPLE_INSTANT} />
      </>,
      'sw-KE',
    )
    expect(screen.getByText('KSh 3,370')).toBeInTheDocument()
    expect(screen.getByText(formatNairobi(SAMPLE_INSTANT, 'sw-KE'))).toBeInTheDocument()
  })

  it('marks the current billing step, including an error', () => {
    const { unmount } = renderUi(<BillingRunStepper current="calculate" />)
    const current = screen.getByRole('listitem', { current: 'step' })
    expect(current).toHaveTextContent('Calculate')
    expect(current).toHaveTextContent('Current')
    expect(current.querySelector('svg')).not.toBeNull()
    expect(screen.getByText('Draft').closest('li')).not.toHaveAttribute('aria-current')
    unmount()

    renderUi(<BillingRunStepper current="post" problem="error" />)
    const failed = screen.getByRole('listitem', { current: 'step' })
    expect(failed).toHaveTextContent('Post')
    expect(failed).toHaveTextContent('Failed')
    expect(failed.querySelector('svg')).not.toBeNull()
  })

  it('announces alerts, banners, and toasts with polite or assertive live regions', () => {
    const { unmount } = renderUi(<Alert tone="error">Broken</Alert>)
    expect(screen.getByRole('alert')).toHaveAttribute('aria-live', 'assertive')
    expect(screen.getByRole('alert').querySelector('svg')).not.toBeNull()
    unmount()

    const info = renderUi(<Alert tone="info">Noted</Alert>)
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite')
    info.unmount()

    const banner = renderUi(<Banner tone="offline">Offline now</Banner>)
    expect(screen.getByRole('alert')).toHaveAttribute('aria-live', 'assertive')
    expect(screen.getByRole('alert')).toHaveTextContent('Offline now')
    banner.unmount()

    renderUi(<Toast>Receipt saved.</Toast>)
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByRole('status')).toHaveTextContent('Receipt saved.')
  })
})

const OUTBOX: OutboxLabelState[] = ['QUEUED', 'SYNCING', 'SYNCED', 'REJECTED', 'CONFLICT']
const OUTBOX_LABEL: Record<OutboxLabelState, string> = {
  QUEUED: 'Saved on phone',
  SYNCING: 'Sending',
  SYNCED: 'Sent',
  REJECTED: 'Fix needed',
  CONFLICT: 'Sent to office',
}

describe('sync bar, photo capture, and state panels', () => {
  it('shows the reader labels, unsent count, live region, and Sync now', () => {
    for (const state of OUTBOX) {
      cleanup()
      const onSyncNow = vi.fn()
      renderUi(<SyncBar state={state} unsentCount={state === 'SYNCED' ? 0 : 2} onSyncNow={onSyncNow} />)
      const live = state === 'REJECTED' ? screen.getByRole('alert') : screen.getByRole('status')
      expect(live).toHaveTextContent(OUTBOX_LABEL[state])
      expect(live).toHaveAttribute('aria-live', state === 'REJECTED' ? 'assertive' : 'polite')
      expect(live.querySelector('svg')).not.toBeNull()
      if (state === 'SYNCED') expect(live).toHaveTextContent('0 unsent readings')
      else expect(live).toHaveTextContent('2 unsent readings')
      fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
      expect(onSyncNow).toHaveBeenCalledTimes(1)
    }
  })

  it('uses the singular unsent phrase and blocks sync when sign-in is required', () => {
    const onSyncNow = vi.fn()
    renderUi(<SyncBar state="QUEUED" unsentCount={1} connection="sign-in" onSyncNow={onSyncNow} />, 'en-KE')
    expect(screen.getByRole('alert')).toHaveTextContent('Saved on phone')
    expect(screen.getByRole('alert')).toHaveTextContent('Sign in to sync')
    expect(screen.getByText('1 unsent reading')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    expect(onSyncNow).not.toHaveBeenCalled()
  })

  it('accepts a camera image, previews it, and reports a bad file', () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:meter')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    renderUi(<PhotoCapture />)
    const input = screen.getByLabelText('Take photo')
    expect(input).toHaveAttribute('accept', 'image/*')
    expect(input).toHaveAttribute('capture', 'environment')
    fireEvent.change(input, { target: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] } })
    expect(screen.getByRole('alert')).toHaveTextContent('Choose an image file.')

    fireEvent.change(input, { target: { files: [new File(['img'], 'meter.jpg', { type: 'image/jpeg' })] } })
    expect(screen.getByRole('status')).toHaveTextContent('Photo ready')
    expect(screen.getByRole('img', { name: 'Meter photo preview' })).toHaveAttribute('src', 'blob:meter')
    expect(screen.getByText('Retake')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }))
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Take photo')).toBeInTheDocument()
  })

  it('renders empty, loading, error, and skeleton states', () => {
    const onRetry = vi.fn()
    const { unmount } = renderUi(
      <>
        <EmptyState />
        <LoadingState />
        <ErrorState onRetry={onRetry} />
        <Skeleton lines={2} />
      </>,
    )
    expect(screen.getByText('Nothing here yet').closest('[role="status"]')?.querySelector('svg')).not.toBeNull()
    expect(screen.getAllByText('Loading').length).toBeGreaterThanOrEqual(2)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveAttribute('aria-live', 'assertive')
    expect(alert.querySelector('svg')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(document.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThan(0)
    unmount()
  })
})
