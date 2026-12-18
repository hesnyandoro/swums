import type { SqlClient } from '../ledger'

export async function insertAudit(
  client: SqlClient,
  input: {
    staffId: string
    action: string
    entityType: string
    entityId: string
    reason?: string | null
    oldValues?: Record<string, unknown> | null
    newValues?: Record<string, unknown> | null
    requestId?: string | null
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (
       actor_kind, actor_staff_id, action, entity_type, entity_id, reason, old_values, new_values, request_id
     ) VALUES (
       'STAFF', $1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8
     )`,
    [
      input.staffId,
      input.action,
      input.entityType,
      input.entityId,
      input.reason ?? null,
      input.oldValues ? JSON.stringify(input.oldValues) : null,
      input.newValues ? JSON.stringify(input.newValues) : null,
      input.requestId ?? null,
    ],
  )
}

export async function resolveStaff(
  client: SqlClient,
  email: string,
): Promise<{ id: string; email: string; role: string }> {
  const result = await client.query<{ id: string; email: string; role: string }>(
    `SELECT id, email, role FROM staff_users WHERE email = lower($1) AND active = true`,
    [email],
  )
  const row = result.rows[0]
  if (!row) {
    throw new Error(`Active staff user not found for ${email}`)
  }
  return row
}

export async function countActiveAdmins(client: SqlClient): Promise<number> {
  const result = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM staff_users WHERE role = 'ADMIN' AND active = true`,
  )
  return Number(result.rows[0]?.count ?? '0')
}

export async function withTransaction<T>(client: SqlClient, work: () => Promise<T>): Promise<T> {
  await client.query('BEGIN')
  try {
    const result = await work()
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
}
