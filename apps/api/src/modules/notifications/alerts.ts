/**
 * Alert dispatch for SMS / DLR / §12 operational events.
 *
 * Independent of Postgres: e-mail (Resend) + SMS (Africa's Talking) must keep
 * working when the database is down. Console sink is always used as a fallback.
 */

import type { AfricasTalkingSmsClient } from './africastalking'

/** Africa's Talking send codes that are not alert-worthy (spec §12). */
export const OK_AT_SEND_STATUS_CODES = [100, 101, 102] as const

export type OkAtSendStatusCode = (typeof OK_AT_SEND_STATUS_CODES)[number]

export function isOkAtSendStatusCode(statusCode: number): boolean {
  return statusCode === 100 || statusCode === 101 || statusCode === 102
}

/** Redact a phone for structured logs (§9.3: never log full numbers). */
export function redactPhone(phone: string | null | undefined): string | null {
  if (!phone) return null
  const trimmed = phone.trim()
  if (trimmed.length < 8) return '***'
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`
}

export type AtSendStatusAlert = {
  kind: 'at_send_status'
  statusCode: number
  notificationId?: string | null
  providerMessageId?: string | null
  status?: string | null
}

export type AtDlrFailureAlert = {
  kind: 'at_dlr_failure'
  dlrStatus: 'Rejected' | 'Failed'
  providerMessageId: string
  failureReason?: string | null
  notificationId?: string | null
  phoneRedacted?: string | null
}

/** Spec §5.1 / INV-12: late-fee job still blocked on the block-alert day (20th at launch). */
export type LateFeeBlockAlert = {
  kind: 'late_fee_block'
  asOfDate: string
  blockAlertDay: number
  gates: readonly string[]
}

/** INV-21: nightly ledger consistency found one or more violations. */
export type LedgerConsistencyAlert = {
  kind: 'ledger_consistency'
  checkedAt: string
  violationCount: number
  summary: string
}

/** 29th reader-sync: active billable accounts missing a reading. */
export type ReaderSyncMissingAlert = {
  kind: 'reader_sync_missing'
  asOfDate: string
  billingPeriod: string
  missingCount: number
  /** Account numbers only — never phones, names, or other PII. */
  accountNumbers: string[]
}

/** Dead-letter cleanup error or open dead-letter threshold. */
export type DeadLetterOpsAlert = {
  kind: 'dead_letter_ops'
  reason: 'cleanup_error' | 'open_threshold'
  message: string
  openCount?: number
  cleanedCount?: number
}

/** Receipts older than 48 hours still PENDING (dashboard / sweeper companion). */
export type ReceiptOver48hAlert = {
  kind: 'receipt_over_48h'
  count: number
  checkedAt: string
}

/** Undismissed UNMATCHED payments older than the threshold (spec §12: 24h). */
export type UnmatchedBacklogAlert = {
  kind: 'unmatched_backlog'
  count: number
  olderThanHours: number
  checkedAt: string
}

/** Paybill reconciliation failure or unclean differences. */
export type ReconciliationFailureAlert = {
  kind: 'reconciliation_failure'
  statementId?: string | null
  message: string
  differenceCount?: number
}

/** No fresh nightly dump, or dump far smaller than yesterday's (spec §12). */
export type StaleDumpAlert = {
  kind: 'stale_dump'
  reason: 'missing' | 'too_old' | 'too_small'
  message: string
  latestKey?: string | null
  ageHours?: number | null
}

export type AlertEvent =
  | AtSendStatusAlert
  | AtDlrFailureAlert
  | LateFeeBlockAlert
  | LedgerConsistencyAlert
  | ReaderSyncMissingAlert
  | DeadLetterOpsAlert
  | ReceiptOver48hAlert
  | UnmatchedBacklogAlert
  | ReconciliationFailureAlert
  | StaleDumpAlert

export interface AlertDispatcher {
  dispatch(event: AlertEvent): void | Promise<void>
}

/** Best-effort structured log sink (always safe; no secrets). */
export function createConsoleAlertDispatcher(): AlertDispatcher {
  return {
    dispatch(event) {
      console.info(JSON.stringify({ event: 'alert.dispatch', ...event }))
    },
  }
}

export type ResendEmailSender = (input: {
  to: string
  subject: string
  text: string
}) => Promise<void>

export type OpsAlertChannels = {
  /** Destination e-mail (never logged as a secret; plain operator address). */
  emailTo?: string | null
  /** Destination MSISDN for alert SMS. */
  smsTo?: string | null
  sendEmail?: ResendEmailSender
  sms?: AfricasTalkingSmsClient
  /** Always logs; defaults to console dispatcher. */
  console?: AlertDispatcher
}

/**
 * DB-independent §12 dispatcher: console + optional Resend e-mail + optional SMS.
 * Never throws; channel failures are logged and swallowed.
 */
export function createOpsAlertDispatcher(channels: OpsAlertChannels = {}): AlertDispatcher {
  const consoleSink = channels.console ?? createConsoleAlertDispatcher()
  return {
    async dispatch(event) {
      try {
        await Promise.resolve(consoleSink.dispatch(event))
      } catch {
        // never break callers
      }

      const { subject, text } = formatAlertMessage(event)

      if (channels.emailTo && channels.sendEmail) {
        try {
          await channels.sendEmail({ to: channels.emailTo, subject, text })
        } catch (error) {
          console.error(
            JSON.stringify({
              event: 'alert.email_failed',
              kind: event.kind,
              error: error instanceof Error ? error.message : 'unknown',
            }),
          )
        }
      }

      if (channels.smsTo && channels.sms) {
        try {
          await channels.sms.send({
            to: channels.smsTo,
            message: text.slice(0, 320),
            correlationId: `alert:${event.kind}`,
          })
        } catch (error) {
          console.error(
            JSON.stringify({
              event: 'alert.sms_failed',
              kind: event.kind,
              phoneRedacted: redactPhone(channels.smsTo),
              error: error instanceof Error ? error.message : 'unknown',
            }),
          )
        }
      }
    },
  }
}

export type ResendEnv = {
  RESEND_API_KEY?: string
  RESEND_FROM_EMAIL?: string
  ALERT_TO_EMAIL?: string
  ALERT_TO_SMS?: string
  fetch?: typeof fetch
}

/** Builds a Resend HTTP sender when API key + from address are present. */
export function createResendEmailSender(env: ResendEnv): ResendEmailSender | undefined {
  const apiKey = env.RESEND_API_KEY?.trim()
  const from = env.RESEND_FROM_EMAIL?.trim()
  if (!apiKey || !from) return undefined
  const fetchImpl = env.fetch ?? fetch
  return async ({ to, subject, text }) => {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ from, to: [to], subject, text }),
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(`Resend HTTP ${response.status}: ${body.slice(0, 200)}`)
    }
  }
}

export function formatAlertMessage(event: AlertEvent): { subject: string; text: string } {
  switch (event.kind) {
    case 'at_send_status':
      return {
        subject: `SWUMS alert: Africa's Talking send status ${event.statusCode}`,
        text: `AT send status ${event.statusCode} (notification=${event.notificationId ?? 'n/a'}).`,
      }
    case 'at_dlr_failure':
      return {
        subject: `SWUMS alert: DLR ${event.dlrStatus}`,
        text: `Delivery report ${event.dlrStatus} for ${event.providerMessageId}.`,
      }
    case 'late_fee_block':
      return {
        subject: `SWUMS alert: late-fee job blocked (${event.asOfDate})`,
        text: `Late-fee job still blocked on block-alert day ${event.blockAlertDay}: ${event.gates.join(', ') || '(no gates)'}.`,
      }
    case 'ledger_consistency':
      return {
        subject: `SWUMS alert: ledger consistency (${event.violationCount})`,
        text: `Ledger consistency check at ${event.checkedAt}: ${event.summary}`,
      }
    case 'reader_sync_missing':
      return {
        subject: `SWUMS alert: reader sync missing ${event.missingCount} (${event.billingPeriod})`,
        text: `On ${event.asOfDate} (EAT), ${event.missingCount} account(s) missing a reading for ${event.billingPeriod}: ${event.accountNumbers.join(', ') || '(none)'}.`,
      }
    case 'dead_letter_ops':
      return {
        subject: `SWUMS alert: dead-letter ${event.reason}`,
        text: event.message,
      }
    case 'receipt_over_48h':
      return {
        subject: `SWUMS alert: ${event.count} receipt(s) over 48h`,
        text: `${event.count} PENDING RECEIPT notification(s) older than 48 hours as of ${event.checkedAt}.`,
      }
    case 'unmatched_backlog':
      return {
        subject: `SWUMS alert: ${event.count} unmatched payment(s)`,
        text: `${event.count} undismissed UNMATCHED payment(s) older than ${event.olderThanHours}h as of ${event.checkedAt}.`,
      }
    case 'reconciliation_failure':
      return {
        subject: 'SWUMS alert: reconciliation failure',
        text: event.message,
      }
    case 'stale_dump':
      return {
        subject: `SWUMS alert: stale dump (${event.reason})`,
        text: event.message,
      }
    default: {
      const _exhaustive: never = event
      return { subject: 'SWUMS alert', text: JSON.stringify(_exhaustive) }
    }
  }
}

/**
 * Spec §12: alert when Africa's Talking returns any send status other than
 * 100, 101 or 102. No-op for OK codes. Never throws.
 */
export function maybeAlertAtSendStatus(
  dispatcher: AlertDispatcher | undefined,
  statusCode: number | null | undefined,
  meta?: Omit<AtSendStatusAlert, 'kind' | 'statusCode'>,
): void {
  if (statusCode === null || statusCode === undefined) return
  if (isOkAtSendStatusCode(statusCode)) return
  if (!dispatcher) return
  try {
    void dispatcher.dispatch({
      kind: 'at_send_status',
      statusCode,
      notificationId: meta?.notificationId ?? null,
      providerMessageId: meta?.providerMessageId ?? null,
      status: meta?.status ?? null,
    })
  } catch {
    // Alert path must not break send / DLR handling.
  }
}

/** Spec §12: alert when a Rejected or Failed delivery report arrives. */
export function maybeAlertAtDlrFailure(
  dispatcher: AlertDispatcher | undefined,
  input: {
    dlrStatus: string
    providerMessageId: string
    failureReason?: string | null
    notificationId?: string | null
    phone?: string | null
  },
): void {
  if (input.dlrStatus !== 'Rejected' && input.dlrStatus !== 'Failed') return
  if (!dispatcher) return
  try {
    void dispatcher.dispatch({
      kind: 'at_dlr_failure',
      dlrStatus: input.dlrStatus,
      providerMessageId: input.providerMessageId,
      failureReason: input.failureReason ?? null,
      notificationId: input.notificationId ?? null,
      phoneRedacted: redactPhone(input.phone),
    })
  } catch {
    // Alert path must not break DLR handling.
  }
}

/** Fire a ledger-consistency alert when violations were found. Never throws. */
export function alertLedgerConsistency(
  dispatcher: AlertDispatcher | undefined,
  input: Omit<LedgerConsistencyAlert, 'kind'>,
): void {
  if (!dispatcher) return
  if (input.violationCount <= 0) return
  try {
    void dispatcher.dispatch({ kind: 'ledger_consistency', ...input })
  } catch {
    // never break cron
  }
}

/** Fire a 29th reader-sync missing-readings alert. Never throws. */
export function alertReaderSyncMissing(
  dispatcher: AlertDispatcher | undefined,
  input: Omit<ReaderSyncMissingAlert, 'kind'>,
): void {
  if (!dispatcher) return
  if (input.missingCount <= 0) return
  try {
    void dispatcher.dispatch({ kind: 'reader_sync_missing', ...input })
  } catch {
    // never break cron
  }
}

/** Fire a dead-letter ops alert (cleanup error / open threshold). Never throws. */
export function alertDeadLetterOps(
  dispatcher: AlertDispatcher | undefined,
  input: Omit<DeadLetterOpsAlert, 'kind'>,
): void {
  if (!dispatcher) return
  try {
    void dispatcher.dispatch({ kind: 'dead_letter_ops', ...input })
  } catch {
    // never break cron
  }
}

/** Receipt-over-48h helper for cron/admin. Never throws. */
export function alertReceiptsOver48h(
  dispatcher: AlertDispatcher | undefined,
  input: Omit<ReceiptOver48hAlert, 'kind'>,
): void {
  if (!dispatcher) return
  if (input.count <= 0) return
  try {
    void dispatcher.dispatch({ kind: 'receipt_over_48h', ...input })
  } catch {
    // never break callers
  }
}

/** Undismissed UNMATCHED backlog helper for cron/admin. Never throws. */
export function alertUnmatchedBacklog(
  dispatcher: AlertDispatcher | undefined,
  input: Omit<UnmatchedBacklogAlert, 'kind'>,
): void {
  if (!dispatcher) return
  if (input.count <= 0) return
  try {
    void dispatcher.dispatch({ kind: 'unmatched_backlog', ...input })
  } catch {
    // never break callers
  }
}

/** Reconciliation failure helper for cron/admin. Never throws. */
export function alertReconciliationFailure(
  dispatcher: AlertDispatcher | undefined,
  input: Omit<ReconciliationFailureAlert, 'kind'>,
): void {
  if (!dispatcher) return
  try {
    void dispatcher.dispatch({ kind: 'reconciliation_failure', ...input })
  } catch {
    // never break callers
  }
}

/** Stale / missing dump helper for cron/admin. Never throws. */
export function alertStaleDump(
  dispatcher: AlertDispatcher | undefined,
  input: Omit<StaleDumpAlert, 'kind'>,
): void {
  if (!dispatcher) return
  try {
    void dispatcher.dispatch({ kind: 'stale_dump', ...input })
  } catch {
    // never break callers
  }
}
