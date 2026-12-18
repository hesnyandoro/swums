import type { Report, ReportId } from '@swums/api-contract'
import { api } from '../api'
import { downloadBlob } from '../ui/csv'
import { HttpError } from '../query'
import type { ReportRequestQuery } from './report-query'

async function throwIfNotOk(response: Response): Promise<void> {
  if (response.ok) return
  let code = `HTTP_${response.status}`
  try {
    const body = (await response.json()) as { error?: { code?: string } }
    if (body.error?.code) code = body.error.code
  } catch {
    // Non-JSON errors still surface as the status code.
  }
  throw new HttpError(response.status, code)
}

export async function getReport(report: ReportId, query: ReportRequestQuery): Promise<Report> {
  const response = await api.admin.reports[':report'].$get({ param: { report }, query })
  await throwIfNotOk(response)
  return response.json() as Promise<Report>
}

/** Download `GET /admin/reports/{report}/csv` with the same filters as the JSON report. */
export async function downloadReportCsv(report: ReportId, query: ReportRequestQuery): Promise<string> {
  const response = await api.admin.reports[':report'].csv.$get({ param: { report }, query })
  await throwIfNotOk(response)
  const header = response.headers.get('content-disposition') ?? ''
  const filename = /filename="([^"]+)"/.exec(header)?.[1] ?? `${report}.csv`
  // Keep the server bytes. The API already emits RFC 4180 (CRLF, quoted fields).
  const blob = await response.blob()
  downloadBlob(filename, blob.type ? blob : new Blob([blob], { type: 'text/csv;charset=utf-8' }))
  return filename
}
