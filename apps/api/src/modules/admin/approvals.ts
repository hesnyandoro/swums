/**
 * B3.03 unified approvals inbox — virtual over billing runs + draft tariffs
 * (notes/corrections remain create-as-approved until a future migration stores PENDING).
 *
 * Tariff REJECT cannot use RETIRED (DB forbids DRAFT→RETIRED); drafts are deleted and a
 * `tariff.reject` audit row preserves REJECTED inbox history.
 */

import type { Approval, ApprovalStatus } from '@swums/api-contract'
import type { Clock } from '../../clock'
import { approveBillingRun, cancelBillingRun } from '../billing/run'
import type { SqlClient } from '../ledger'
import { insertAudit, resolveStaff } from './audit'
import { AdminError } from './errors'
import { publishTariff } from './tariffs'
import { decodeCursor, encodeCursor, formatTimestamp } from './time'

export type ListApprovalsQuery = {
  limit?: number
  cursor?: string
  status?: ApprovalStatus
}

type RawApproval = Approval & { sort_at: string }

export async function listApprovals(
  client: SqlClient,
  query: ListApprovalsQuery,
): Promise<{ items: Approval[]; next_cursor: string | null }> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200)
  const status = query.status ?? 'PENDING'

  const items: RawApproval[] = []

  if (status === 'PENDING' || status === 'APPROVED' || status === 'REJECTED') {
    const runStatuses =
      status === 'PENDING'
        ? ['CALCULATED']
        : status === 'APPROVED'
          ? ['APPROVED', 'POSTED', 'DISPATCHED']
          : ['CANCELLED']
    const runs = await client.query<{
      id: string
      billing_period: string
      status: string
      initiated_email: string | null
      approved_email: string | null
      created_at: Date | string
      updated_at: Date | string
    }>(
      `SELECT br.id, br.billing_period, br.status,
              init.email AS initiated_email, appr.email AS approved_email,
              br.created_at, br.updated_at
         FROM billing_runs br
         LEFT JOIN staff_users init ON init.id = br.initiated_by
         LEFT JOIN staff_users appr ON appr.id = br.approved_by
        WHERE br.status = ANY($1::text[])
        ORDER BY br.created_at DESC`,
      [runStatuses],
    )
    for (const row of runs.rows) {
      const approvalStatus: ApprovalStatus =
        row.status === 'CANCELLED' ? 'REJECTED' : row.status === 'CALCULATED' ? 'PENDING' : 'APPROVED'
      items.push({
        id: row.id,
        kind: 'BILLING_RUN',
        subject_id: row.id,
        summary: `Billing run ${row.billing_period} (${row.status})`,
        requested_by: row.initiated_email ?? 'system',
        requested_at: formatTimestamp(row.created_at),
        status: approvalStatus,
        decided_by: approvalStatus === 'PENDING' ? null : row.approved_email,
        decided_at: approvalStatus === 'PENDING' ? null : formatTimestamp(row.updated_at),
        sort_at: formatTimestamp(row.created_at),
      })
    }

    if (status === 'PENDING' || status === 'APPROVED') {
      const tariffStatuses = status === 'PENDING' ? ['DRAFT'] : ['PUBLISHED']
      const tariffs = await client.query<{
        id: string
        name: string
        version: number
        status: string
        published_email: string | null
        created_at: Date | string
        published_at: Date | string | null
        creator_email: string | null
      }>(
        `SELECT t.id, t.name, t.version, t.status, pub.email AS published_email,
                t.created_at, t.published_at,
                (
                  SELECT s.email
                    FROM audit_log al
                    JOIN staff_users s ON s.id = al.actor_staff_id
                   WHERE al.entity_type = 'tariff' AND al.entity_id = t.id::text
                   ORDER BY al.occurred_at ASC, al.id ASC
                   LIMIT 1
                ) AS creator_email
           FROM tariffs t
           LEFT JOIN staff_users pub ON pub.id = t.published_by
          WHERE t.status = ANY($1::text[])
          ORDER BY t.created_at DESC`,
        [tariffStatuses],
      )
      for (const row of tariffs.rows) {
        const approvalStatus: ApprovalStatus = row.status === 'DRAFT' ? 'PENDING' : 'APPROVED'
        items.push({
          id: row.id,
          kind: 'TARIFF_PUBLISH',
          subject_id: row.id,
          summary: `Tariff ${row.name} v${row.version}`,
          requested_by: row.creator_email ?? row.published_email ?? 'system',
          requested_at: formatTimestamp(row.created_at),
          status: approvalStatus,
          decided_by: approvalStatus === 'PENDING' ? null : row.published_email,
          decided_at:
            approvalStatus === 'PENDING'
              ? null
              : row.published_at
                ? formatTimestamp(row.published_at)
                : formatTimestamp(row.created_at),
          sort_at: formatTimestamp(row.created_at),
        })
      }
    }

    if (status === 'REJECTED') {
      const rejected = await client.query<{
        entity_id: string
        occurred_at: Date | string
        actor_email: string | null
        reason: string | null
        new_values: { name?: string; version?: number; summary?: string } | null
      }>(
        `SELECT al.entity_id, al.occurred_at, s.email AS actor_email, al.reason, al.new_values
           FROM audit_log al
           LEFT JOIN staff_users s ON s.id = al.actor_staff_id
          WHERE al.entity_type = 'tariff' AND al.action = 'tariff.reject'
          ORDER BY al.occurred_at DESC`,
      )
      for (const row of rejected.rows) {
        const name = row.new_values?.name ?? 'tariff'
        const version = row.new_values?.version
        items.push({
          id: row.entity_id,
          kind: 'TARIFF_PUBLISH',
          subject_id: row.entity_id,
          summary:
            row.new_values?.summary ??
            (version !== undefined ? `Tariff ${name} v${version} rejected` : `Tariff ${name} rejected`),
          requested_by: row.actor_email ?? 'system',
          requested_at: formatTimestamp(row.occurred_at),
          status: 'REJECTED',
          decided_by: row.actor_email,
          decided_at: formatTimestamp(row.occurred_at),
          sort_at: formatTimestamp(row.occurred_at),
        })
      }
    }
  }

  items.sort((a, b) => (a.sort_at < b.sort_at ? 1 : a.sort_at > b.sort_at ? -1 : a.id.localeCompare(b.id)))

  let start = 0
  if (query.cursor) {
    let cursor: { createdAt: string; id: string }
    try {
      cursor = decodeCursor(query.cursor)
    } catch {
      throw new AdminError('VALIDATION_FAILED', 'Invalid pagination cursor')
    }
    const idx = items.findIndex((item) => item.sort_at === cursor.createdAt && item.id === cursor.id)
    start = idx >= 0 ? idx + 1 : 0
  }

  const page = items.slice(start, start + limit)
  const hasMore = start + limit < items.length
  const last = page[page.length - 1]
  return {
    items: page.map(({ sort_at: _s, ...rest }) => rest),
    next_cursor: hasMore && last ? encodeCursor(last.sort_at, last.id) : null,
  }
}

export async function decideApproval(
  client: SqlClient,
  input: {
    approvalId: string
    decision: 'APPROVE' | 'REJECT'
    reason?: string
    actorEmail: string
    requestId?: string | null
    clock: Clock
  },
): Promise<Approval> {
  const now = formatTimestamp(input.clock.now())

  const asBilling = await client.query<{ id: string; status: string }>(
    `SELECT id, status FROM billing_runs WHERE id = $1`,
    [input.approvalId],
  )
  if (asBilling.rows[0]) {
    if (asBilling.rows[0].status !== 'CALCULATED') {
      throw new AdminError('CONFLICT', `Billing run is ${asBilling.rows[0].status}, not pending approval`)
    }
    if (input.decision === 'APPROVE') {
      const run = await approveBillingRun(client, {
        runId: input.approvalId,
        actorEmail: input.actorEmail,
        requestId: input.requestId,
      })
      return {
        id: run.id,
        kind: 'BILLING_RUN',
        subject_id: run.id,
        summary: `Billing run ${run.billing_period} (APPROVED)`,
        requested_by: run.initiated_by,
        requested_at: run.created_at,
        status: 'APPROVED',
        decided_by: run.approved_by,
        decided_at: now,
      }
    }
    const reason = (input.reason ?? 'Rejected from approvals inbox').trim()
    const run = await cancelBillingRun(client, {
      runId: input.approvalId,
      actorEmail: input.actorEmail,
      reason,
      requestId: input.requestId,
    })
    return {
      id: run.id,
      kind: 'BILLING_RUN',
      subject_id: run.id,
      summary: `Billing run ${run.billing_period} (CANCELLED)`,
      requested_by: run.initiated_by,
      requested_at: run.created_at,
      status: 'REJECTED',
      decided_by: input.actorEmail.toLowerCase(),
      decided_at: now,
    }
  }

  const asTariff = await client.query<{ id: string; status: string; name: string; version: number }>(
    `SELECT id, status, name, version FROM tariffs WHERE id = $1`,
    [input.approvalId],
  )
  if (asTariff.rows[0]) {
    if (asTariff.rows[0].status !== 'DRAFT') {
      throw new AdminError('CONFLICT', `Tariff is ${asTariff.rows[0].status}, not pending publish`)
    }
    if (input.decision === 'APPROVE') {
      const tariff = await publishTariff(client, {
        tariffId: input.approvalId,
        actorEmail: input.actorEmail,
        requestId: input.requestId,
      })
      return {
        id: tariff.id,
        kind: 'TARIFF_PUBLISH',
        subject_id: tariff.id,
        summary: `Tariff ${tariff.name} v${tariff.version}`,
        requested_by: tariff.published_by ?? input.actorEmail.toLowerCase(),
        requested_at: now,
        status: 'APPROVED',
        decided_by: tariff.published_by,
        decided_at: now,
      }
    }

    const staff = await resolveStaff(client, input.actorEmail).catch(() => {
      throw new AdminError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
    })
    const reason = (input.reason ?? 'Rejected from approvals inbox').trim()
    await insertAudit(client, {
      staffId: staff.id,
      action: 'tariff.reject',
      entityType: 'tariff',
      entityId: input.approvalId,
      reason,
      newValues: {
        name: asTariff.rows[0].name,
        version: asTariff.rows[0].version,
        summary: `Tariff ${asTariff.rows[0].name} v${asTariff.rows[0].version} rejected`,
      },
      requestId: input.requestId,
    })
    // Reject = delete draft tariff (only DRAFT may be deleted; DRAFT→RETIRED is forbidden).
    await client.query(`DELETE FROM tariff_slabs WHERE tariff_id = $1`, [input.approvalId])
    await client.query(`DELETE FROM tariffs WHERE id = $1 AND status = 'DRAFT'`, [input.approvalId])
    return {
      id: input.approvalId,
      kind: 'TARIFF_PUBLISH',
      subject_id: input.approvalId,
      summary: `Tariff ${asTariff.rows[0].name} v${asTariff.rows[0].version} rejected`,
      requested_by: input.actorEmail.toLowerCase(),
      requested_at: now,
      status: 'REJECTED',
      decided_by: input.actorEmail.toLowerCase(),
      decided_at: now,
    }
  }

  throw new AdminError('NOT_FOUND', 'Approval subject not found')
}
