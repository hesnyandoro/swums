/**
 * Daily mid-morning EAT cron dispatcher (B2.10, spec §5).
 *
 * Runs ledger consistency, 29th reader-sync, dead-letter cleanup, and the
 * §12 helper checks. Minute-level jobs (STK Query, receipt sweeper) stay on
 * their own cron expression.
 */

import type { Clock } from '../../clock'
import { ensureDraftBillingRunForClosingPeriod } from '../billing/cron'
import type { SqlClient } from '../ledger/types'
import {
  createAfricasTalkingSmsClient,
  createConsoleAlertDispatcher,
  createOpsAlertDispatcher,
  createResendEmailSender,
  type AlertDispatcher,
} from '../notifications'
import { cleanupHandledDeadLetters, type DeadLetterCleanupResult } from './dead-letter-cleanup'
import { checkLedgerConsistency, type LedgerConsistencyResult } from './ledger-consistency'
import {
  checkReceiptsOver48h,
  checkStaleDump,
  checkUnmatchedBacklog,
} from './ops-helpers'
import { runReaderSyncCheck, type ReaderSyncCheckResult } from './reader-sync'

/** Cloudflare cron for mid-morning EAT (06:00 UTC = 09:00 Africa/Nairobi). */
export const DAILY_CRON = '0 6 * * *'

export type DailyCronEnv = {
  ENVIRONMENT?: string
  OBJECTS: R2Bucket
  RESEND_API_KEY?: string
  RESEND_FROM_EMAIL?: string
  ALERT_TO_EMAIL?: string
  ALERT_TO_SMS?: string
  AT_API_KEY?: string
  AT_USERNAME?: string
  AT_SENDER?: string
  AT_BASE_URL?: string
  AFRICAS_TALKING_API_KEY?: string
  AFRICAS_TALKING_USERNAME?: string
  AFRICAS_TALKING_FROM?: string
  SMS_MODE?: string
}

export type DailyCronSummary = {
  ledger: LedgerConsistencyResult | null
  readerSync: ReaderSyncCheckResult | null
  deadLetterCleanup: DeadLetterCleanupResult | null
  receiptsOver48h: { count: number; alerted: boolean } | null
  unmatchedBacklog: { count: number; alerted: boolean } | null
  staleDump: { ok: boolean; alerted: boolean } | null
  billingDraft: { created: boolean } | null
  errors: string[]
}

export function resolveOpsAlertDispatcher(env: DailyCronEnv, overrides?: AlertDispatcher): AlertDispatcher {
  if (overrides) return overrides
  const sendEmail = createResendEmailSender({
    RESEND_API_KEY: env.RESEND_API_KEY,
    RESEND_FROM_EMAIL: env.RESEND_FROM_EMAIL,
  })
  let sms: ReturnType<typeof createAfricasTalkingSmsClient> | undefined
  try {
    sms = createAfricasTalkingSmsClient({
      SMS_MODE: env.SMS_MODE ?? 'mock',
      AT_API_KEY: env.AT_API_KEY ?? env.AFRICAS_TALKING_API_KEY,
      AT_USERNAME: env.AT_USERNAME ?? env.AFRICAS_TALKING_USERNAME,
      AT_SENDER: env.AT_SENDER ?? env.AFRICAS_TALKING_FROM,
      AT_BASE_URL: env.AT_BASE_URL,
    })
  } catch {
    // Keep SMS channel optional when secrets / mode are incomplete.
  }
  return createOpsAlertDispatcher({
    emailTo: env.ALERT_TO_EMAIL,
    smsTo: env.ALERT_TO_SMS,
    sendEmail,
    sms,
    console: createConsoleAlertDispatcher(),
  })
}

/**
 * Run the daily §12 / INV-04 / INV-21 jobs.
 * Dead-letter cleanup is R2-only and runs even when `client` is null (DB down).
 */
export async function runDailyOpsJobs(input: {
  clock: Clock
  env: DailyCronEnv
  /** When null, DB-backed jobs are skipped; R2 cleanup still runs. */
  client: SqlClient | null
  alerts?: AlertDispatcher
}): Promise<DailyCronSummary> {
  const alerts = resolveOpsAlertDispatcher(input.env, input.alerts)
  const summary: DailyCronSummary = {
    ledger: null,
    readerSync: null,
    deadLetterCleanup: null,
    receiptsOver48h: null,
    unmatchedBacklog: null,
    staleDump: null,
    billingDraft: null,
    errors: [],
  }

  // INV-04: R2 only — must succeed with Postgres down.
  try {
    summary.deadLetterCleanup = await cleanupHandledDeadLetters({
      clock: input.clock,
      objects: input.env.OBJECTS,
      alerts,
    })
  } catch (error) {
    summary.errors.push(`dead_letter_cleanup: ${error instanceof Error ? error.message : 'failed'}`)
  }

  try {
    const stale = await checkStaleDump(input.env.OBJECTS, { clock: input.clock, alerts })
    summary.staleDump = { ok: stale.ok, alerted: stale.alerted }
  } catch (error) {
    summary.errors.push(`stale_dump: ${error instanceof Error ? error.message : 'failed'}`)
  }

  if (!input.client) {
    summary.errors.push('db_skipped: no_client')
    return summary
  }

  try {
    summary.ledger = await checkLedgerConsistency(input.client, { clock: input.clock, alerts })
  } catch (error) {
    summary.errors.push(`ledger_consistency: ${error instanceof Error ? error.message : 'failed'}`)
  }

  try {
    summary.readerSync = await runReaderSyncCheck(input.client, { clock: input.clock, alerts })
  } catch (error) {
    summary.errors.push(`reader_sync: ${error instanceof Error ? error.message : 'failed'}`)
  }

  try {
    const receipts = await checkReceiptsOver48h(input.client, { clock: input.clock, alerts })
    summary.receiptsOver48h = { count: receipts.count, alerted: receipts.alerted }
  } catch (error) {
    summary.errors.push(`receipts_over_48h: ${error instanceof Error ? error.message : 'failed'}`)
  }

  try {
    const unmatched = await checkUnmatchedBacklog(input.client, { clock: input.clock, alerts })
    summary.unmatchedBacklog = { count: unmatched.count, alerted: unmatched.alerted }
  } catch (error) {
    summary.errors.push(`unmatched_backlog: ${error instanceof Error ? error.message : 'failed'}`)
  }

  try {
    const draft = await ensureDraftBillingRunForClosingPeriod(input.client, {
      todayNairobi: input.clock.todayNairobi(),
    })
    summary.billingDraft = { created: draft.created }
  } catch (error) {
    summary.errors.push(`billing_draft: ${error instanceof Error ? error.message : 'failed'}`)
  }

  return summary
}

export function isDailyCron(cron: string | null | undefined): boolean {
  return cron === DAILY_CRON
}
