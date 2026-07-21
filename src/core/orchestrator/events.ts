import { withTx, type Tx } from '@/lib/db'
import { DomainError } from '@/lib/errors'

/** Thrown when a runner discovers that another orchestrator has taken over the build (its lease epoch is stale). */
export class LeaseLostError extends DomainError {
  constructor(buildId: string) { super('LEASE_LOST', `Build ${buildId} is owned by another orchestrator.`) }
}

export type FailureCategory = 'model' | 'tooling' | 'infrastructure' | 'user' | 'policy'

export interface EventInput { type: string; taskId?: string | null; agent?: string | null; category?: FailureCategory | null; payload?: Record<string, unknown> }

/**
 * Append one event. The build row is bumped with `lease_epoch = $2` in the WHERE clause, so a stale orchestrator
 * (fenced out by a newer epoch) cannot append: the UPDATE matches nothing and the append throws.
 */
export async function appendEvent(tx: Tx, buildId: string, epoch: number, e: EventInput): Promise<number> {
  const r = await tx.one('UPDATE builds SET last_seq = last_seq + 1 WHERE id=$1 AND lease_epoch=$2 RETURNING last_seq', [buildId, epoch])
  if (!r) throw new LeaseLostError(buildId)
  await tx.query('INSERT INTO build_events (build_id, seq, type, task_id, agent_ref, category, payload) VALUES ($1,$2,$3,$4,$5,$6,$7)', [buildId, r.last_seq, e.type, e.taskId ?? null, e.agent ?? null, e.category ?? null, JSON.stringify(e.payload ?? {})])
  return r.last_seq as number
}

/** Run `fn` in a transaction that first locks the build row and verifies the caller still holds the lease. */
export async function fenced<T>(buildId: string, epoch: number, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withTx(async (tx) => {
    const b = await tx.one('SELECT lease_epoch FROM builds WHERE id=$1 FOR UPDATE', [buildId])
    if (!b || b.lease_epoch !== epoch) throw new LeaseLostError(buildId)
    return fn(tx)
  })
}
