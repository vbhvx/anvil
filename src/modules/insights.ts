import { q } from '@/lib/db'
import { planOf, type PlanKey } from '@/lib/plans'
import { usageFor } from './builds'

/** Everything the dashboard shows for one workspace. */
export async function getDashboard(workspaceId: string, plan: PlanKey) {
  const counts = await q.one(
    `SELECT (SELECT count(*)::int FROM projects WHERE workspace_id=$1 AND archived_at IS NULL) AS projects,
            (SELECT count(*)::int FROM builds b JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 AND b.created_at >= date_trunc('month', now())) AS builds_month,
            (SELECT count(*)::int FROM builds b JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 AND b.status IN ('planning','building','assembling','verifying','repairing')) AS active,
            (SELECT COALESCE(sum(b.spent_tokens),0)::bigint FROM builds b JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 AND b.created_at >= date_trunc('month', now())) AS tokens_month`, [workspaceId])
  const recent = await q.rows(
    `SELECT b.id, b.number, b.status, b.created_at, p.slug AS project_slug, p.name AS project_name FROM builds b JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 ORDER BY b.created_at DESC LIMIT 6`, [workspaceId])
  return { ...counts, tokens_month: Number(counts.tokens_month), recent, usage: await usageFor(workspaceId, plan), plan: planOf(plan) }
}

export const RANGES = [7, 30, 90] as const
export type Range = (typeof RANGES)[number]
export const parseRange = (v: string | undefined): Range => (RANGES.includes(Number(v) as Range) ? (Number(v) as Range) : 30)

/** Success rate, retries, cost and requirement coverage over a window. */
export async function getAnalytics(workspaceId: string, days: Range) {
  const since = `now() - ($2 || ' days')::interval`
  const args = [workspaceId, String(days)]
  const outcome = await q.rows(`SELECT b.status, count(*)::int AS n FROM builds b JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 AND b.created_at > ${since} GROUP BY b.status`, args)
  const totals = await q.one(
    `SELECT count(*)::int AS builds, COALESCE(sum(b.repair_cycles),0)::int AS repairs, COALESCE(sum(b.spent_tokens),0)::bigint AS tokens, COALESCE(sum(b.spent_cost_micros),0)::bigint AS cost, COALESCE(sum(b.sandbox_seconds),0)::int AS sandbox
       FROM builds b JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 AND b.created_at > ${since}`, args)
  const rounds = await q.one(
    `SELECT COALESCE(avg(x.n),0)::float AS avg_rounds, COALESCE(sum(CASE WHEN x.n>1 THEN 1 ELSE 0 END),0)::int AS revised, count(*)::int AS tasks
       FROM (SELECT t.id, max(cs.round) AS n FROM tasks t JOIN change_sets cs ON cs.task_id=t.id JOIN builds b ON b.id=t.build_id JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 AND b.created_at > ${since} GROUP BY t.id) x`, args)
  const causes = await q.rows(`SELECT e.category, count(*)::int AS n FROM build_events e JOIN builds b ON b.id=e.build_id JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 AND e.category IS NOT NULL AND b.created_at > ${since} GROUP BY e.category ORDER BY n DESC`, args)
  const cov = await q.one(
    `SELECT count(*) FILTER (WHERE r.kind<>'non_goal')::int AS total,
            count(*) FILTER (WHERE r.kind<>'non_goal' AND EXISTS (SELECT 1 FROM test_results tr JOIN verification_checks c ON c.id=tr.check_id WHERE tr.requirement_ref=r.ref AND tr.status='passed' AND c.build_id=b.id))::int AS verified
       FROM builds b JOIN projects p ON p.id=b.project_id JOIN requirements r ON r.set_id=b.requirement_set_id
      WHERE p.workspace_id=$1 AND b.status='succeeded' AND b.created_at > ${since}`, args)
  const daily = await q.rows(`SELECT date_trunc('day', b.created_at)::date AS day, count(*)::int AS builds, count(*) FILTER (WHERE b.status='succeeded')::int AS ok FROM builds b JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 AND b.created_at > ${since} GROUP BY 1 ORDER BY 1`, args)
  const byStatus = Object.fromEntries(outcome.map((o) => [o.status as string, o.n as number]))
  const finished = (byStatus.succeeded ?? 0) + (byStatus.partial ?? 0) + (byStatus.failed ?? 0) + (byStatus.budget_exceeded ?? 0)
  return {
    byStatus, builds: totals.builds as number, finished, successRate: finished ? (byStatus.succeeded ?? 0) / finished : null,
    repairCycles: totals.repairs as number, tokens: Number(totals.tokens), costMicros: Number(totals.cost), sandboxSeconds: totals.sandbox as number,
    avgRounds: rounds.avg_rounds as number, revisedTasks: rounds.revised as number, tasks: rounds.tasks as number, causes, coverage: { verified: cov.verified as number, total: cov.total as number }, daily,
  }
}

/** Searchable audit history for the workspace. */
export async function searchAudit(workspaceId: string, opts: { q?: string; kind?: string; limit?: number } = {}) {
  const params: unknown[] = [workspaceId]
  let where = 'a.workspace_id=$1'
  if (opts.kind) { params.push(`${opts.kind}.%`); where += ` AND a.action LIKE $${params.length}` }
  if (opts.q) {
    params.push(`%${opts.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`)
    const n = params.length
    where += ` AND (a.actor_label ILIKE $${n} OR a.action ILIKE $${n} OR COALESCE(a.target,'') ILIKE $${n} OR a.detail::text ILIKE $${n})`
  }
  params.push(opts.limit ?? 200)
  return q.rows(`SELECT a.id, a.actor_label, a.action, a.target, a.detail, a.created_at FROM audit_log a WHERE ${where} ORDER BY a.created_at DESC LIMIT $${params.length}`, params)
}
