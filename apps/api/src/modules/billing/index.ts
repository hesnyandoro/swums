/**
 * Billing boundary.
 * B1.06: tariff engine, half-up whole-shilling rounding (INV-09) — pure.
 * B1.07: round_date and 25th-to-25th catch-up slicing (INV-10) — pure.
 * B2.06: monthly billing run state machine, calculate, approve, post, dump-gate (INV-18).
 */
export const billingModuleId = 'billing' as const

export { BillingInputError, roundHalfUpToShilling } from './decimal'
export { parseTariff, type SlabCharge, type Tariff, type TariffInput, type TariffSlabInput } from './tariff'
export {
  calculateWaterInvoice,
  splitVolumeByDays,
  waterChargeKes,
  type InvoiceLineDraft,
  type InvoiceLineType,
  type WaterInvoice,
  type WaterSliceInput,
} from './invoice'
export {
  calculateCatchUpInvoice,
  catchUpSlices,
  isInRoundWindow,
  readingMonth,
  resolveRoundDate,
  type CatchUpInvoice,
  type CatchUpInvoiceInput,
  type CatchUpSlice,
  type PeriodStart,
} from './catchup'
export {
  BillingRunError,
  billingRunErrorHttpStatus,
  billingRunErrorToEnvelopeCode,
  type BillingRunErrorCode,
} from './errors'
export {
  DUMP_MARKER_PREFIX,
  DUMP_MAX_AGE_MS,
  checkDumpGate,
  putVerifiedDumpMarker,
  verifiedDumpMarkerKey,
  type DumpGateResult,
  type VerifiedDumpMarker,
} from './dump-gate'
export {
  closingBillingPeriod,
  isBillingRunCronDay,
  periodFromRoundDate,
  periodRoundDate,
} from './period'
export {
  ensureDraftBillingRunForClosingPeriod,
  type EnsureDraftResult,
} from './cron'
export {
  approveBillingRun,
  calculateBillingRun,
  cancelBillingRun,
  createBillingRun,
  getAdminInvoice,
  getBillingRun,
  listAdminInvoices,
  listBillingRunItems,
  listBillingRuns,
  postBillingRun,
  withBillingTransaction,
  type AdminInvoiceDto,
  type AdminInvoiceSummaryDto,
  type BillingRunCounts,
  type BillingRunDto,
  type BillingRunItemDto,
  type BillingRunItemStatus,
} from './run'
