import { q } from '@/lib/db'

/** The review queue: change sets waiting for a person (escalated after three agent rounds) and exports waiting for approval. */
export async function reviewQueue(workspaceId: string) {
  const changeSets = await q.rows(
    `SELECT cs.id, cs.summary, cs.round, cs.files_changed, cs.additions, cs.deletions, cs.created_at, t.key AS task_key, t.title AS task_title, b.id AS build_id, b.number, p.slug AS project_slug, p.name AS project_name
       FROM change_sets cs JOIN tasks t ON t.id=cs.task_id JOIN builds b ON b.id=cs.build_id JOIN projects p ON p.id=b.project_id
      WHERE p.workspace_id=$1 AND cs.status='in_review' AND t.failure='escalated' ORDER BY cs.created_at`, [workspaceId])
  const exports = await q.rows(
    `SELECT e.id, e.kind, e.created_at, e.target, u.name AS requested_name, b.number, p.slug AS project_slug, p.name AS project_name, b.id AS build_id
       FROM exports e JOIN builds b ON b.id=e.build_id JOIN projects p ON p.id=e.project_id LEFT JOIN users u ON u.id=e.requested_by
      WHERE e.workspace_id=$1 AND e.status='pending_review' ORDER BY e.created_at`, [workspaceId])
  return { changeSets, exports }
}
export async function reviewCount(workspaceId: string): Promise<number> {
  const r = await reviewQueue(workspaceId)
  return r.changeSets.length + r.exports.length
}
