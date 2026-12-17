/**
 * Billing boundary.
 * B1.06: tariff engine, half-up whole-shilling rounding (INV-09) — pure.
 * B1.07: round_date and 25th-to-25th catch-up slicing (INV-10) — pure.
 * B2.06: monthly billing run state machine, calculate, approve, post, dump-gate (INV-18).
 * B2.08: invoice PDF (pdf-lib), signed link, Bill ready dispatch.
 * B2.09: late-fee engine, safe-to-run gates, job log, disconnection query (INV-11/12/20).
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
export { dispatchBillingRun } from './dispatch'
export {
  DEFAULT_PAYBILL,
  generateInvoicePdfBytes,
  invoicePdfR2Key,
  loadInvoicePdfData,
  persistInvoicePdf,
  sha256Hex,
  type GenerateInvoicePdfInput,
  type InvoicePdfData,
} from './pdf'
export {
  buildPdfOutboxMessage,
  enqueuePdfOutbox,
  isPdfOutbox,
  isPdfOutboxDlq,
  isPdfOutboxMessage,
  PDF_OUTBOX_QUEUE_NAME,
  type PdfOutboxMessage,
} from './pdf-queue'
export {
  handlePdfOutbox,
  handlePdfOutboxDlq,
  processInvoicePdfJob,
  type ProcessInvoicePdfOutcome,
} from './pdf-consumer'
export {
  DEFAULT_INVOICE_LINK_TTL_SECONDS,
  resolveInvoiceLinkTtlSeconds,
  signInvoiceLinkToken,
  signedLinkUrl,
  verifyInvoiceLinkToken,
  type SignedLinkClaims,
  type VerifySignedLinkResult,
} from './signed-link'
export {
  renderSignedLinkBillPage,
  renderSignedLinkExpiredPage,
  renderSignedLinkInvalidPage,
} from './signed-link-html'
export {
  addCalendarDays,
  dateInSameMonth,
  dayOfMonth,
  dueDateExclusiveEnd,
  isBeforeDueDateCutoff,
  lastDayOfMonth,
  latenessCutoffExclusiveEnd,
} from './late-fee-cutoff'
export { invoiceWasLateAtDueDate, type LatenessResult } from './late-fee-lateness'
export { invoiceHasNoticeProof, type NoticeProofKind, type NoticeProofResult } from './late-fee-proof'
export {
  countOpenDeadLetters,
  countRawCallbacksWithoutPayment,
  evaluateLateFeeGates,
  rawCallbackCorrelationId,
  type LateFeeGateDeps,
  type LateFeeGateEvaluation,
  type QueueBacklogReader,
} from './late-fee-gates'
export {
  applyLateFeeForInvoice,
  applyLateFeesForDate,
  listLateFeeCandidates,
  type ApplyLateFeeResult,
  type ApplyLateFeesSummary,
  type LateFeeCandidate,
} from './late-fee-engine'
export {
  isLateFeeJobWindow,
  lateFeeBlockAlertDate,
  LateFeeJobError,
  runLateFeeJob,
  runLateFeeJobIfDue,
  type LateFeeJobRunDto,
  type LateFeeJobSettings,
  type RunLateFeeJobInput,
} from './late-fee-job'
export {
  listDisconnections,
  type DisconnectionEntryDto,
  type ListDisconnectionsResult,
} from './disconnections'
export {
  listLateFees,
  setInvoiceNoLateFee,
  type LateFeeListItem,
  type ListLateFeesResult,
} from './late-fee-admin'
