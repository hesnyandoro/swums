import { http, HttpResponse, type HttpHandler } from 'msw'
import { reportCsv, reportFixture } from './report-fixtures'

/** Dev/test handlers for the five B3.02 reports. Registered ahead of the generic contract examples. */
export function reportMockHandlers(): HttpHandler[] {
  return [
    http.get('*/admin/reports/:report/csv', ({ params }) => {
      const report = String(params.report)
      const body = reportCsv(report)
      if (!body) {
        return HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'Unknown report' } },
          { status: 404 },
        )
      }
      return new HttpResponse(body, {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${report}_2027-01-14.csv"`,
        },
      })
    }),
    http.get('*/admin/reports/:report', ({ request, params }) => {
      const fixture = reportFixture(String(params.report))
      if (!fixture) {
        return HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'Unknown report' } },
          { status: 404 },
        )
      }
      const url = new URL(request.url)
      const disconnection =
        params.report === 'aged-debtors' &&
        (url.searchParams.get('tab') === 'disconnection' || url.searchParams.get('disconnection_eligible') === 'true')
      if (!disconnection) return HttpResponse.json(fixture)
      return HttpResponse.json({
        ...fixture,
        rows: fixture.rows.filter((row) => row.disconnection_eligible === 'true'),
      })
    }),
  ]
}
