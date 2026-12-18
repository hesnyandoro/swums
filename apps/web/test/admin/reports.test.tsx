// @vitest-environment jsdom
import { createMockHandlers } from '@swums/api-contract/mocks'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router'
import '@testing-library/jest-dom/vitest'
import { emptyFilters, type ReportRow } from '../../src/admin/report-query'
import { ReportsView, type ReportsViewProps } from '../../src/admin/screens/reports'
import { adminRoutes } from '../../src/admin/routes'
import { apiBaseUrl } from '../../src/api'
import { reportFixture } from '../../src/mocks/report-fixtures'
import { reportMockHandlers } from '../../src/mocks/report-handlers'
import { Providers } from '../../src/providers'
import { renderUi } from '../ui/render'

const server = setupServer(...createMockHandlers({ baseUrl: apiBaseUrl }))

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  cleanup()
  server.resetHandlers()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

function rowsOf(report: string): ReportRow[] {
  return reportFixture(report)?.rows ?? []
}

function view(overrides: Partial<ReportsViewProps> = {}) {
  const props: ReportsViewProps = {
    report: 'collections-by-day',
    filters: emptyFilters(),
    phase: 'ready',
    rows: rowsOf('collections-by-day'),
    onReport: () => undefined,
    onApply: () => undefined,
    onDownload: () => undefined,
    ...overrides,
  }
  return renderUi(<ReportsView {...props} />)
}

describe('reports view', () => {
  it('shows collections totals and leaves reversed rows out of the table', () => {
    view()
    const totals = screen.getByRole('region', { name: 'Totals' })
    expect(within(totals).getByText('Payments')).toBeInTheDocument()
    expect(within(totals).getByText('3')).toBeInTheDocument()
    expect(within(totals).getByText('KSh 3,870')).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'PAYBILL' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'CASH' })).toBeInTheDocument()
    expect(screen.queryByRole('cell', { name: 'TOTAL' })).not.toBeInTheDocument()
    expect(screen.getByText(/Reversed payments are excluded/)).toBeInTheDocument()
  })

  it('renders every launch report on the shared table', () => {
    const titles = {
      'collections-by-day': 'Collections by day',
      'aged-debtors': 'Aged debtors',
      'unmatched-payments': 'Unmatched payments',
      'consumption-by-meter': 'Consumption by meter',
      'revenue-vs-collection': 'Revenue vs collection',
    } as const
    const markers = {
      'collections-by-day': 'PAYBILL',
      'aged-debtors': 'Amina Example',
      'unmatched-payments': 'RCPT-STALE',
      'consumption-by-meter': 'M-100',
      'revenue-vs-collection': '75.00%',
    } as const
    for (const report of Object.keys(titles) as (keyof typeof titles)[]) {
      cleanup()
      view({ report, rows: rowsOf(report) })
      expect(screen.getByRole('heading', { name: titles[report] })).toBeInTheDocument()
      expect(screen.getByRole('tab', { name: titles[report], selected: true })).toBeInTheDocument()
      expect(screen.getByRole('cell', { name: markers[report] })).toBeInTheDocument()
    }
  })

  it('explains every disconnection reason and the disconnection tab', () => {
    const reasons = [
      'NO_DELIVERY_PROOF_BY_12TH',
      'BALANCE_CLEARED',
      'ACCOUNT_CLOSED',
      'DISPUTED_OR_WAIVED',
      'NOT_YET_ELIGIBLE',
      'NOT_LATE_AT_DUE',
    ] as const
    const labels = [
      'No delivery proof by the 12th',
      'Balance cleared',
      'Account closed',
      'Disputed or late fee waived',
      'Not yet eligible',
      'Not late at the due date',
    ]
    const rows: ReportRow[] = [
      {
        account_number: 'H12',
        customer_name: 'Amina Example',
        account_status: 'ACTIVE',
        balance_kes: '10.00',
        current_kes: '0.00',
        days_1_30_kes: '1.00',
        days_31_60_kes: '2.00',
        days_61_90_kes: '3.00',
        days_90_plus_kes: '4.00',
        disconnection_eligible: 'true',
        disconnection_reason: null,
        oldest_due_date: '2026-11-15',
      },
      ...reasons.map((reason, index) => ({
        account_number: `H${index + 20}`,
        customer_name: reason,
        account_status: 'ACTIVE',
        balance_kes: '10.00',
        current_kes: '0.00',
        days_1_30_kes: '0.00',
        days_31_60_kes: '0.00',
        days_61_90_kes: '0.00',
        days_90_plus_kes: '10.00',
        disconnection_eligible: 'false',
        disconnection_reason: reason,
        oldest_due_date: '2026-10-15',
      })),
    ]
    const onApply = vi.fn()
    const { unmount } = view({ report: 'aged-debtors', rows, onApply })
    expect(screen.getByText('Eligible for disconnection')).toBeInTheDocument()
    for (const label of labels) expect(screen.getByText(label)).toBeInTheDocument()
    expect(screen.getByText('Yes')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Disconnection' }))
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ tab: 'disconnection' }))
    unmount()

    view({
      report: 'aged-debtors',
      filters: { ...emptyFilters(), tab: 'disconnection' },
      rows: rows.filter((row) => row.disconnection_eligible === 'true'),
    })
    expect(screen.getByText(/Section 7.2/)).toBeInTheDocument()
    expect(screen.getByText('Eligible for disconnection')).toBeInTheDocument()
    expect(screen.queryByText('No delivery proof by the 12th')).not.toBeInTheDocument()
  })

  it('marks unmatched payments older than 48 hours and masks the payer phone', () => {
    const rows = [
      ...rowsOf('unmatched-payments'),
      {
      receipt_number: 'RCPT-RAW',
      amount_kes: '100',
      account_ref: 'H12',
      payer_phone: '+254712345678',
      status: 'UNMATCHED',
      review_reason: null,
      method: 'CASH',
      paid_at: '2027-01-14T09:30:00+03:00',
      age_hours: '1',
      stale_over_48h: 'false',
    },
    ]
    view({ report: 'unmatched-payments', rows })
    expect(screen.getByRole('cell', { name: '>48h' })).toBeInTheDocument()
    expect(screen.getByText('Intent mismatch')).toBeInTheDocument()
    expect(screen.getByText('+2547****0001')).toBeInTheDocument()
    expect(screen.getByText('+2547****5678')).toBeInTheDocument()
    expect(screen.queryByText('+254712345678')).not.toBeInTheDocument()
    const stale = screen.getByRole('cell', { name: '>48h' }).closest('tr')
    expect(stale?.className).toContain('bg-pending-bg')
    const totals = screen.getByRole('region', { name: 'Totals' })
    expect(within(totals).getByText('Over 48 hours')).toBeInTheDocument()
  })

  it('shows consumption dials to 3 decimals, flags, and revenue rates', () => {
    const { unmount } = view({ report: 'consumption-by-meter', rows: rowsOf('consumption-by-meter') })
    expect(screen.getByText('1250.500')).toBeInTheDocument()
    expect(screen.getByText('1275.250')).toBeInTheDocument()
    expect(screen.getByText('24.750')).toBeInTheDocument()
    expect(screen.getByText('Estimated')).toBeInTheDocument()
    expect(screen.getByText('No access')).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'Domestic' })).toBeInTheDocument()
    unmount()

    view({ report: 'revenue-vs-collection', rows: rowsOf('revenue-vs-collection') })
    expect(screen.getByText('75.00%')).toBeInTheDocument()
    expect(screen.getByText('100.00%')).toBeInTheDocument()
    const totals = screen.getByRole('region', { name: 'Totals' })
    expect(within(totals).getByText('86.11%')).toBeInTheDocument()
    expect(within(totals).getByText('KSh 2,500.00')).toBeInTheDocument()
  })

  it('applies each report filter and refuses an invalid date', () => {
    const onApply = vi.fn()
    const { unmount } = view({ onApply })
    fireEvent.change(screen.getByLabelText('From'), { target: { value: 'not-a-date' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(onApply).not.toHaveBeenCalled()
    expect(screen.getByText('Use a date as YYYY-MM-DD')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2027-01-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2027-01-14' } })
    fireEvent.change(screen.getByLabelText('Channel'), { target: { value: 'BANK' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({ from: '2027-01-01', to: '2027-01-14', method: 'BANK' }),
    )
    unmount()

    const consumptionApply = vi.fn()
    view({
      report: 'consumption-by-meter',
      rows: rowsOf('consumption-by-meter'),
      onApply: consumptionApply,
    })
    expect(screen.queryByLabelText('Channel')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '2027-01' } })
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: 'H12' } })
    fireEvent.change(screen.getByLabelText('Meter serial'), { target: { value: 'M-100' } })
    fireEvent.change(screen.getByLabelText('Tariff'), { target: { value: 'COMMERCIAL' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(consumptionApply).toHaveBeenCalledWith(
      expect.objectContaining({
        period: '2027-01',
        account_number: 'H12',
        meter_serial: 'M-100',
        customer_category: 'COMMERCIAL',
      }),
    )
  })

  it('pages the table and triggers CSV download', () => {
    const onDownload = vi.fn()
    view({ onDownload, pageSize: 1, csvMessage: 'Preparing CSV download' })
    expect(screen.getByRole('cell', { name: 'PAYBILL' })).toBeInTheDocument()
    expect(screen.queryByRole('cell', { name: 'CASH' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByText('Page 2 / 2')).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'CASH' })).toBeInTheDocument()
    expect(screen.getByText('Preparing CSV download')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Download CSV/ }))
    expect(onDownload).toHaveBeenCalledOnce()
  })

  it('shows empty, loading, error, forbidden, and signed-out states', () => {
    const onRetry = vi.fn()
    const { unmount } = view({ phase: 'loading', rows: [] })
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(screen.getByRole('button', { name: /Download CSV/ })).toBeDisabled()
    unmount()

    const { unmount: unmountEmpty } = view({ phase: 'empty', rows: [] })
    expect(screen.getByText('No rows for these filters')).toBeInTheDocument()
    unmountEmpty()

    const { unmount: unmountError } = view({ phase: 'error', rows: [], onRetry })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()
    unmountError()

    const { unmount: unmountForbidden } = view({ phase: 'forbidden', rows: [] })
    expect(screen.getByRole('alert')).toHaveTextContent('Reader accounts cannot open them')
    unmountForbidden()

    view({ phase: 'unauthorized', rows: [] })
    expect(screen.getByRole('alert')).toHaveTextContent('Sign in again')
  })

  it('switches the report copy to Kiswahili', () => {
    renderUi(
      <ReportsView
        report="collections-by-day"
        filters={emptyFilters()}
        phase="ready"
        rows={rowsOf('collections-by-day')}
        onReport={() => undefined}
        onApply={() => undefined}
        onDownload={() => undefined}
      />,
      'sw-KE',
    )
    expect(screen.getByRole('heading', { name: 'Makusanyo kwa siku' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tumia vichujio' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Wadaiwa kwa umri' })).toBeInTheDocument()
    expect(screen.getByText('KSh 3,870')).toBeInTheDocument()
  })
})

describe('reports page against the live client', () => {
  function renderReports(path = '/admin/reports/collections-by-day') {
    const router = createMemoryRouter(adminRoutes, { initialEntries: [path], basename: '/admin' })
    render(
      <Providers>
        <RouterProvider router={router} />
      </Providers>,
    )
    return router
  }

  it('loads every report mock from the dev handlers', async () => {
    server.use(...reportMockHandlers())
    const aged = (await (await fetch(`${apiBaseUrl}/admin/reports/aged-debtors`)).json()) as {
      report: string
      rows: { disconnection_reason: string | null }[]
    }
    expect(aged.report).toBe('aged-debtors')
    expect(aged.rows.some((row) => row.disconnection_reason === 'NO_DELIVERY_PROOF_BY_12TH')).toBe(true)
    const csv = await fetch(`${apiBaseUrl}/admin/reports/unmatched-payments/csv`)
    expect(csv.headers.get('content-type')).toContain('text/csv')
    expect(await csv.text()).toContain('RCPT-STALE')
    const filtered = (await (
      await fetch(`${apiBaseUrl}/admin/reports/aged-debtors?tab=disconnection&disconnection_eligible=true`)
    ).json()) as { rows: { account_number: string }[] }
    expect(filtered.rows.map((row) => row.account_number)).toEqual(['H12'])
  })

  it('requests JSON and CSV with the active filters, then the disconnection tab', async () => {
    const hits: string[] = []
    server.use(
      http.get(`${apiBaseUrl}/admin/reports/:report/csv`, ({ request }) => {
        hits.push(request.url)
        return new HttpResponse('day,channel\r\n"14 Jan, 2027",PAYBILL\r\n', {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="collections-by-day_2027-01-14.csv"',
          },
        })
      }),
      http.get(`${apiBaseUrl}/admin/reports/:report`, ({ request, params }) => {
        hits.push(request.url)
        const fixture = reportFixture(String(params.report))
        const url = new URL(request.url)
        const disconnection =
          params.report === 'aged-debtors' &&
          (url.searchParams.get('tab') === 'disconnection' || url.searchParams.get('disconnection_eligible') === 'true')
        const body = fixture && disconnection ? { ...fixture, rows: fixture.rows.filter((row) => row.disconnection_eligible === 'true') } : fixture
        return HttpResponse.json(body)
      }),
    )
    const blobs: { text: () => Promise<string> }[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((value) => {
      if (value && typeof value === 'object' && 'text' in value && typeof value.text === 'function') {
        blobs.push(value as { text: () => Promise<string> })
      }
      return 'blob:report-csv'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)

    const router = renderReports()
    expect(await screen.findByRole('heading', { name: 'Collections by day' })).toBeInTheDocument()
    expect(await screen.findByRole('cell', { name: 'PAYBILL' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2027-01-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2027-01-14' } })
    fireEvent.change(screen.getByLabelText('Channel'), { target: { value: 'PAYBILL' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    await waitFor(() => expect(router.state.location.search).toContain('from=2027-01-01'))
    expect(router.state.location.search).toContain('method=PAYBILL')
    await waitFor(() => expect(screen.getByRole('button', { name: /Download CSV/ })).toBeEnabled())

    fireEvent.click(screen.getByRole('button', { name: /Download CSV/ }))
    await waitFor(() => expect(screen.getByText(/CSV downloaded/)).toBeInTheDocument())
    const csvHit = hits.find((url) => url.includes('/csv'))
    expect(csvHit).toContain('/admin/reports/collections-by-day/csv')
    expect(csvHit).toContain('from=2027-01-01')
    expect(csvHit).toContain('to=2027-01-14')
    expect(csvHit).toContain('method=PAYBILL')
    expect(blobs).toHaveLength(1)
    expect(await blobs[0]?.text()).toBe('day,channel\r\n"14 Jan, 2027",PAYBILL\r\n')

    fireEvent.click(screen.getByRole('tab', { name: 'Aged debtors' }))
    expect(await screen.findByRole('heading', { name: 'Aged debtors' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Disconnection' }))
    await waitFor(() => expect(router.state.location.search).toContain('tab=disconnection'))
    expect(router.state.location.search).toContain('disconnection_eligible=true')
    await waitFor(() => {
      expect(hits.some((url) => url.includes('/aged-debtors') && url.includes('disconnection_eligible=true'))).toBe(true)
    })
    expect(await screen.findByText('Eligible for disconnection')).toBeInTheDocument()
    expect(screen.queryByText('Otieno Example')).not.toBeInTheDocument()
  })

  it('denies a reader without calling the report', async () => {
    let reportsCalled = false
    server.use(
      http.get(`${apiBaseUrl}/admin/me`, () =>
        HttpResponse.json({ kind: 'staff', email: 'reader@example.com', role: 'READER' }),
      ),
      http.get(`${apiBaseUrl}/admin/reports/:report`, () => {
        reportsCalled = true
        return HttpResponse.json(reportFixture('collections-by-day'))
      }),
    )
    renderReports()
    expect(await screen.findByRole('alert')).toHaveTextContent('Reader accounts cannot open them')
    expect(reportsCalled).toBe(false)
  })

  it('shows a signed-out state on 401', async () => {
    server.use(
      http.get(`${apiBaseUrl}/admin/me`, () =>
        HttpResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in' } }, { status: 401 }),
      ),
    )
    renderReports()
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign in again')
  })

  it('shows a forbidden state when the report returns 403', async () => {
    server.use(
      http.get(`${apiBaseUrl}/admin/reports/:report`, () =>
        HttpResponse.json({ error: { code: 'FORBIDDEN', message: 'no' } }, { status: 403 }),
      ),
    )
    renderReports()
    expect(await screen.findByRole('alert')).toHaveTextContent('Reader accounts cannot open them')
  })
})
