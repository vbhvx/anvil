import { q, withTx } from '@/lib/db'
import { appendEvent, LeaseLostError } from './events'

/** One orchestrator per build: a lease with an epoch that fences stale writers. */
export interface Lease { buildId: string; owner: string; epoch: number }

export const DEFAULT_LEASE_MS = 30_000

/** Take the lease if it is free, expired or already ours. Every successful acquisition bumps the epoch. */
export async function acquireLease(buildId: string, owner: string, ttlMs = DEFAULT_LEASE_MS, force = false): Promise<Lease | null> {
  return withTx(async (tx) => {
    const r = await tx.one(
      `UPDATE builds SET lease_owner=$2, lease_epoch=lease_epoch+1, lease_expires_at=now() + ($3 || ' milliseconds')::interval
        WHERE id=$1 AND status IN ('planning','building','assembling','verifying','repairing')
          AND ($4 OR lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at < now() OR lease_owner=$2)
        RETURNING lease_epoch`,
      [buildId, owner, String(ttlMs), force],
    )
    if (!r) return null
    await appendEvent(tx, buildId, r.lease_epoch, { type: 'lease.acquired', payload: { owner, epoch: r.lease_epoch } })
    return { buildId, owner, epoch: r.lease_epoch as number }
  })
}

export async function heartbeat(l: Lease, ttlMs = DEFAULT_LEASE_MS): Promise<void> {
  const r = await q.one(`UPDATE builds SET lease_expires_at=now() + ($3 || ' milliseconds')::interval WHERE id=$1 AND lease_epoch=$2 RETURNING id`, [l.buildId, l.epoch, String(ttlMs)])
  if (!r) throw new LeaseLostError(l.buildId)
}

export async function releaseLease(l: Lease): Promise<void> {
  await q.exec('UPDATE builds SET lease_owner=NULL, lease_expires_at=NULL WHERE id=$1 AND lease_epoch=$2', [l.buildId, l.epoch])
}

/** Builds that are running but whose lease is free or expired: candidates for takeover. */
export async function orphanedBuilds(limit = 20): Promise<string[]> {
  const rows = await q.rows(
    `SELECT id FROM builds WHERE status IN ('planning','building','assembling','verifying','repairing') AND NOT paused
        AND plan_state <> 'awaiting_approval' AND (lease_owner IS NULL OR lease_expires_at < now()) ORDER BY created_at LIMIT $1`, [limit])
  return rows.map((r) => r.id as string)
}
