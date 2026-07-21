import { q, type Tx } from './db'
import { newId } from './ids'

export interface AuditActor { id?: string | null; label: string }

export interface AuditInput {
  workspaceId: string
  actor: AuditActor
  action: string
  target?: string | null
  detail?: Record<string, unknown>
}

/** Audit rows record approvals, exports (with destination), key changes, deletions and account lifecycle events. */
export async function audit(input: AuditInput, tx?: Tx) {
  const params = [newId('aud'), input.workspaceId, input.actor.id ?? null, input.actor.label, input.action, input.target ?? null, JSON.stringify(input.detail ?? {})]
  const sql = 'INSERT INTO audit_log (id, workspace_id, actor_id, actor_label, action, target, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)'
  if (tx) await tx.query(sql, params)
  else await q.exec(sql, params)
}
