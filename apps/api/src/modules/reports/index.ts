import type { ReportId } from '@swums/api-contract'
import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger/types'
import { agedDebtors } from './aged-debtors'
import { collectionsByDay } from './collections-by-day'
import { consumptionByMeter } from './consumption-by-meter'
import { reportToCsv, csvFilename, escapeCsvField, toCsv } from './csv'
import { revenueVsCollection } from './revenue-vs-collection'
import { unmatchedPayments } from './unmatched-payments'
import {
  ReportsError,
  type ReportContext,
  type ReportQuery,
  type ReportResult,
} from './types'

export {
  ReportsError,
  escapeCsvField,
  toCsv,
  reportToCsv,
  csvFilename,
  type ReportQuery,
  type ReportResult,
}

export async function runReport(
  client: SqlClient,
  clock: Clock,
  reportId: ReportId,
  query: ReportQuery,
): Promise<ReportResult> {
  const ctx: ReportContext = { client, clock, query }
  switch (reportId) {
    case 'collections-by-day':
      return collectionsByDay(ctx)
    case 'aged-debtors':
      return agedDebtors(ctx)
    case 'unmatched-payments':
      return unmatchedPayments(ctx)
    case 'consumption-by-meter':
      return consumptionByMeter(ctx)
    case 'revenue-vs-collection':
      return revenueVsCollection(ctx)
    default: {
      const _exhaustive: never = reportId
      throw new ReportsError('NOT_FOUND', `Unknown report: ${String(_exhaustive)}`)
    }
  }
}
