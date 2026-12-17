/**
 * B2.10 operational jobs: §12 alerts, INV-21 ledger consistency,
 * 29th reader-sync, INV-04 dead-letter cleanup.
 */

export {
  DAILY_CRON,
  isDailyCron,
  resolveOpsAlertDispatcher,
  runDailyOpsJobs,
  type DailyCronEnv,
  type DailyCronSummary,
} from './daily-cron'
export {
  DEAD_LETTER_RETENTION_DAYS,
  OPEN_DEAD_LETTER_ALERT_THRESHOLD,
  cleanupHandledDeadLetters,
  type DeadLetterCleanupDeps,
  type DeadLetterCleanupResult,
} from './dead-letter-cleanup'
export {
  checkLedgerConsistency,
  type ConsistencyViolation,
  type LedgerConsistencyDeps,
  type LedgerConsistencyResult,
} from './ledger-consistency'
export {
  RECEIPT_OVER_48H_MS,
  STALE_DUMP_MAX_AGE_MS,
  UNMATCHED_ALERT_HOURS,
  checkReceiptsOver48h,
  checkStaleDump,
  checkUnmatchedBacklog,
  reportReconciliationFailure,
  type ReceiptOver48hResult,
  type ReconciliationFailureInput,
  type StaleDumpCheckResult,
  type UnmatchedBacklogResult,
} from './ops-helpers'
export {
  READER_SYNC_DAY,
  isReaderSyncDay,
  listAccountsMissingReaderSync,
  readerSyncBillingPeriod,
  runReaderSyncCheck,
  type ReaderSyncCheckDeps,
  type ReaderSyncCheckResult,
} from './reader-sync'
