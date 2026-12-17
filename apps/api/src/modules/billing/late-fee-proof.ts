/**
 * Notice-proof gate for late fees and the disconnection list (INV-11 / INV-14 / INV-20).
 *
 * Valid proof: BILL SMS with delivered_at before proof cut-off exclusive end,
 * or a MANUAL notice with recorded_at before that same instant.
 */

import { countsAsDeliveryProof } from '../notifications/proof'
import type { SqlClient } from '../ledger'

export type NoticeProofKind = 'DELIVERED_SMS' | 'MANUAL_NOTICE'

export type NoticeProofResult =
  | { ok: true; proof: NoticeProofKind }
  | { ok: false; proof: null }

/**
 * Whether the invoice has valid notice proof by its proof_cutoff_date.
 * A delivery report received at or after the exclusive end does not count.
 */
export async function invoiceHasNoticeProof(
  client: SqlClient,
  input: { invoiceId: string; accountId: string; period: string; proofCutoffDate: string },
): Promise<NoticeProofResult> {
  const notices = await client.query<{
    channel: string
    dlr_status: string | null
    delivered_at: Date | string | null
    recorded_at: Date | string | null
  }>(
    `SELECT channel, dlr_status, delivered_at, recorded_at
       FROM notifications
      WHERE account_id = $1
        AND period = $2
        AND kind = 'BILL'
      ORDER BY created_at ASC`,
    [input.accountId, input.period],
  )

  for (const row of notices.rows) {
    if (
      countsAsDeliveryProof({
        proofCutoffDate: input.proofCutoffDate,
        channel: row.channel,
        dlrStatus: row.dlr_status,
        deliveredAt: row.delivered_at,
        recordedAt: row.recorded_at,
      })
    ) {
      return {
        ok: true,
        proof: row.channel === 'MANUAL' ? 'MANUAL_NOTICE' : 'DELIVERED_SMS',
      }
    }
  }

  // MANUAL notices may be recorded without sharing the BILL kind row's period
  // constraints when entered via bulk mark — still require period match when set.
  const manual = await client.query<{
    recorded_at: Date | string | null
  }>(
    `SELECT recorded_at
       FROM notifications
      WHERE account_id = $1
        AND channel = 'MANUAL'
        AND kind = 'BILL'
        AND (period IS NULL OR period = $2)
      ORDER BY recorded_at ASC NULLS LAST`,
    [input.accountId, input.period],
  )

  for (const row of manual.rows) {
    if (
      countsAsDeliveryProof({
        proofCutoffDate: input.proofCutoffDate,
        channel: 'MANUAL',
        recordedAt: row.recorded_at,
      })
    ) {
      return { ok: true, proof: 'MANUAL_NOTICE' }
    }
  }

  return { ok: false, proof: null }
}
