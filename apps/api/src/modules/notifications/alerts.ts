/**
 * Alert dispatch for SMS / DLR events (spec §5.5, §12).
 *
 * Independent of Postgres: e-mail/SMS alerting must keep working when the
 * database is down. B2.10 may replace the console sink with a real channel.
 */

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

export type AlertEvent = AtSendStatusAlert | AtDlrFailureAlert | LateFeeBlockAlert

export interface AlertDispatcher {
  dispatch(event: AlertEvent): void | Promise<void>
}

/** Best-effort structured log sink; B2.10 replaces with e-mail + SMS. */
export function createConsoleAlertDispatcher(): AlertDispatcher {
  return {
    dispatch(event) {
      console.info(JSON.stringify({ event: 'alert.dispatch', ...event }))
    },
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
