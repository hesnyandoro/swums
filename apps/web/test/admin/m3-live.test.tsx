// @vitest-environment jsdom
import type { ReactElement } from 'react'
import { ids, tariffExample } from '@swums/api-contract'
import { createMockHandlers } from '@swums/api-contract/mocks'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { apiBaseUrl } from '../../src/api'
import { getAccountImportTemplate } from '../../src/admin/m3-api'
import AccountImportPage from '../../src/admin/screens/account-import'
import ApprovalsPage from '../../src/admin/screens/approvals'
import CorrectionsPage from '../../src/admin/screens/corrections'
import CustomersPage from '../../src/admin/screens/customers'
import DashboardPage from '../../src/admin/screens/dashboard'
import DeadLettersPage from '../../src/admin/screens/dead-letters'
import TariffsPage from '../../src/admin/screens/tariffs'
import { Providers } from '../../src/providers'

const server = setupServer(...createMockHandlers({ baseUrl: apiBaseUrl }))

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  cleanup()
  server.resetHandlers()
})
afterAll(() => server.close())

function renderPage(ui: ReactElement) {
  return render(<Providers>{ui}</Providers>)
}

const SAMPLE_CSV = [
  'account_number,customer_name,phone,email,address,tariff_category,opening_balance_date,opening_reading_m3,opening_balance_kes,meter_serial,dial_digits,meter_make,meter_model,installation_date',
  'H12,Test Resident A,+254700000001,,"House H12, Example Estate",DOMESTIC,2026-11-10,1200.000,0.00,TEST-MTR-0001,5,,,2026-11-10',
].join('\n')

describe('staff M3 live contract', () => {
  it('shows a clear late-fee block and forces a run with a reason', async () => {
    let body: unknown
    server.use(
      http.post(`${apiBaseUrl}/admin/late-fee-job/run`, async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({
          id: ids.lateFeeJob,
          run_at: '2027-01-16T09:00:00+03:00',
          as_of_date: '2027-01-15',
          outcome: 'FORCED',
          blocking_gates: [],
          fees_applied: 0,
          run_by: 'owner@example.com',
          reason: 'Owner override',
        })
      }),
    )
    renderPage(<DashboardPage />)
    expect(await screen.findByText('Late fees are not blocked.')).toBeInTheDocument()
    expect(screen.getByTestId('late-fee-block')).toHaveAttribute('data-blocked', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Force late-fee run' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'Owner override' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Force run' }))
    expect(await screen.findAllByText(/Forced/)).not.toHaveLength(0)
    expect(body).toEqual({ force: true, reason: 'Owner override' })
  })

  it('lists a receipt pending over 48 hours and hides force run when the owner gate is closed', async () => {
    server.use(
      http.get(`${apiBaseUrl}/admin/dashboard`, () =>
        HttpResponse.json({
          late_fee_block: {
            blocked: true,
            gates: ['OPEN_DEAD_LETTERS'],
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
          open_dead_letters: 1,
          undismissed_unmatched: 0,
          queue_backlog: 0,
          last_heartbeat_at: null,
        }),
      ),
    )
    renderPage(<DashboardPage />)
    expect(await screen.findByTestId('stale-receipt')).toHaveTextContent('H12')
    expect(screen.queryByText('H14')).not.toBeInTheDocument()
    expect(screen.getByTestId('late-fee-block')).toHaveAttribute('data-blocked', 'true')
    expect(screen.queryByRole('button', { name: 'Force late-fee run' })).not.toBeInTheDocument()
  })

  it('opens Customer 360, the ledger, and an ACCESS request', async () => {
    renderPage(<CustomersPage />)
    expect(await screen.findByText('Test Resident A')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(await screen.findByText('TEST-2026-12-0001')).toBeInTheDocument()
    expect(screen.getByText('H12')).toBeInTheDocument()
    expect(screen.getByText('1200.000')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show ledger' }))
    expect(await screen.findByText('KSh 3,370.00')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Resident asked at the office' } })
    fireEvent.click(screen.getByRole('button', { name: 'Record request' }))
    expect(await screen.findByText(/f8000000-0000-4000-8000-000000000001/)).toBeInTheDocument()
  })

  it('disables publish after the server reports SAME_APPROVER', async () => {
    server.use(
      http.get(`${apiBaseUrl}/admin/tariffs`, () =>
        HttpResponse.json({
          items: [{ ...tariffExample, status: 'DRAFT', published_by: null }],
          next_cursor: null,
        }),
      ),
      http.post(`${apiBaseUrl}/admin/tariffs/:id/publish`, () =>
        HttpResponse.json({ error: { code: 'SAME_APPROVER', message: 'SAME_APPROVER.' } }, { status: 409 }),
      ),
    )
    renderPage(<TariffsPage />)
    const publish = await screen.findByRole('button', { name: 'Publish' })
    expect(publish).toBeEnabled()
    fireEvent.click(publish)
    expect(await screen.findByText(/different admin must publish/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled()
    expect(screen.getByText(/Another admin has to approve this/)).toBeInTheDocument()
  })

  it('approves a pending credit note from the inbox', async () => {
    renderPage(<ApprovalsPage />)
    expect(await screen.findByText('Credit note KSh 100.00 on H12')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'Checked against the bill' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    expect(await screen.findByText('Approved')).toBeInTheDocument()
  })

  it('posts a credit note that stays pending a second approver', async () => {
    renderPage(<CorrectionsPage />)
    expect(await screen.findByRole('button', { name: 'Submit correction' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Amount KSh'), { target: { value: '100.5' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Billing error on the sample' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit correction' }))
    expect(await screen.findByText('Recorded. It waits for a second approver.')).toBeInTheDocument()
  })

  it('reads dead letters from the R2 routes only, including dismiss', async () => {
    const paths: string[] = []
    const onStart = ({ request }: { request: Request }) => {
      paths.push(new URL(request.url).pathname)
    }
    server.events.on('request:start', onStart)
    try {
      renderPage(<DeadLettersPage />)
      expect(await screen.findByText('mpesa-inbox')).toBeInTheDocument()
      expect(screen.getByText(/database is down/)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
      const dialog = screen.getByRole('dialog')
      fireEvent.change(within(dialog).getByLabelText('Reason (required)'), {
        target: { value: 'Poison message inspected' },
      })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Dismiss' }))
      expect(await screen.findByText('DISMISSED')).toBeInTheDocument()
      expect(paths.length).toBeGreaterThan(0)
      expect(paths.every((path) => path.startsWith('/admin/dead-letters'))).toBe(true)
    } finally {
      server.events.removeListener('request:start', onStart)
    }
  })

  it('previews import errors, then confirms a clean 50-account batch', async () => {
    const csv = await getAccountImportTemplate()
    expect(csv).toContain('opening_reading_m3')
    expect(csv).toContain('opening_balance_kes')

    renderPage(<AccountImportPage />)
    fireEvent.change(screen.getByLabelText('Account CSV'), { target: { value: SAMPLE_CSV } })
    fireEvent.click(screen.getByRole('button', { name: 'Preview dry-run' }))
    expect(await screen.findByText('1200.000')).toBeInTheDocument()
    expect(screen.getByText('account_number is required')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm import' })).toBeDisabled()

    server.use(
      http.post(`${apiBaseUrl}/admin/imports/accounts/preview`, () =>
        HttpResponse.json({
          import_id: ids.accountImport,
          valid_count: 50,
          error_count: 0,
          rows: [
            {
              row_no: 1,
              key: 'H12',
              errors: [],
              warnings: [],
              normalized: {
                account_number: 'H12',
                opening_reading_m3: '1200.567',
                opening_balance_kes: '1500.00',
              },
            },
          ],
          expires_at: '2027-01-14T13:00:00+03:00',
          content_sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          totals: {
            debit_opening_balance_kes: '1500.00',
            credit_opening_balance_kes: '0.00',
            net_opening_balance_kes: '1500.00',
          },
        }),
      ),
      http.post(`${apiBaseUrl}/admin/imports/accounts/confirm`, async ({ request }) => {
        const body = (await request.json()) as { import_id: string; csv: string; content_sha256?: string }
        expect(body.import_id).toBe(ids.accountImport)
        expect(body.csv).toContain('1200.000')
        expect(body.content_sha256).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
        expect(request.headers.get('idempotency-key')).toBeTruthy()
        return HttpResponse.json(
          {
            imported: 50,
            import_id: ids.accountImport,
            content_sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            net_opening_balance_kes: '1500.00',
          },
          { status: 201 },
        )
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Preview dry-run' }))
    expect(await screen.findByTestId('reading-1')).toHaveTextContent('1200.567')
    expect(screen.getAllByText('KSh 1,500.00').length).toBeGreaterThan(0)
    const confirm = screen.getByRole('button', { name: 'Confirm import' })
    expect(confirm).toBeEnabled()
    fireEvent.click(confirm)
    expect(await screen.findByText(/Imported/)).toBeInTheDocument()
    expect(screen.getByText('50')).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByText('KSh 1,500.00').length).toBeGreaterThan(0))
  })
})
