import { q, withTx } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import { audit } from '@/lib/audit'
import { planOf } from '@/lib/plans'
import { kickBuild } from '@/core/runtime'
import { ENGINE_VERSION } from '@/core/orchestrator/runner'
import { DEFAULT_BUDGETS, type Budgets } from '@/core/orchestrator/gateway'
import { buildReport } from '@/core/orchestrator/report'
import { validatePlan } from '@/core/agents/plan'
import { diffFor, getChangeSet, loadChangeFiles } from '@/core/repo/changesets'
import { enforceRateLimit } from '@/lib/rate-limit'
import type { User } from './identity'
import { requireVerified } from './identity'
import { approvedSet, getSet, type Project } from './projects'
import type { Tenant } from './workspaces'

export const ACTIVE_STATUSES = ['planning', 'building', 'assembling', 'verifying', 'repairing']

export type CommandKind = 'pause' | 'resume' | 'cancel' | 'approve_plan' | 'reject_plan' | 'edit_decision' | 'human_decision'

const period = () => new Date().toISOString().slice(0, 7)

export async function usageFor(workspaceId: string, plan: string) {
  const u = await q.one('SELECT builds, tokens, sandbox_seconds FROM usage_counters WHERE workspace_id=$1 AND period=$2', [workspaceId, period()])
  const p = planOf(plan)
  return {
    builds: { used: u?.builds ?? 0, limit: p.buildsPerMonth },
    tokens: { used: Number(u?.tokens ?? 0), limit: p.tokensPerMonth },
    sandboxMinutes: { used: Math.ceil((u?.sandbox_seconds ?? 0) / 60), limit: p.sandboxMinutesPerMonth },
  }
}

export interface StartOptions { scenario?: 'clean' | 'realistic'; requirePlanApproval?: boolean; budgets?: Partial<Budgets>; delta?: boolean; /** Create the build but leave running it to the caller (tests, a separate orchestrator process). */ autoRun?: boolean }

export async function startBuild(t: Tenant, actor: User, project: Project, opts: StartOptions = {}) {
  if (!t.can('start_build')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can start builds.')
  requireVerified(actor, 'start a build')
  if (t.workspace.status !== 'active') throw new DomainError('INVALID_STATE', 'This workspace is paused.')
  enforceRateLimit('build-start', t.workspace.id, 10, 3600)
  const set = await approvedSet(project.id)
  if (!set) throw new DomainError('VALIDATION', 'Approve the requirements before starting a build.', { code: 'requirements_unapproved' })
  const usage = await usageFor(t.workspace.id, t.workspace.plan)
  if (usage.builds.used >= usage.builds.limit) throw new DomainError('LIMIT_EXCEEDED', `The ${planOf(t.workspace.plan).name} plan allows ${usage.builds.limit} builds a month. Upgrade to start more.`, { code: 'plan_limit', limit: 'builds' })
  if (usage.tokens.used >= usage.tokens.limit) throw new DomainError('LIMIT_EXCEEDED', 'The monthly token allowance is used up.', { code: 'plan_limit', limit: 'tokens' })
  if (usage.sandboxMinutes.used >= usage.sandboxMinutes.limit) throw new DomainError('LIMIT_EXCEEDED', 'The monthly sandbox minutes are used up.', { code: 'plan_limit', limit: 'sandbox_minutes' })
  const plan = planOf(t.workspace.plan)
  const budgets: Budgets = { ...DEFAULT_BUDGETS, parallelism: plan.parallelism, ...(opts.budgets ?? {}) }
  const id = newId('bld')
  const scenario = opts.scenario === 'clean' ? 'clean' : 'realistic'
  await withTx(async (tx) => {
    await tx.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [project.id])
    const active = await tx.one(`SELECT id FROM builds WHERE project_id=$1 AND status = ANY($2)`, [project.id, ACTIVE_STATUSES])
    if (active) throw new DomainError('CONFLICT', 'A build is already running for this project.', { code: 'build_active', build: active.id })
    const n = ((await tx.one('SELECT COALESCE(max(number),0)::int AS n FROM builds WHERE project_id=$1', [project.id]))!.n as number) + 1
    let parent: string | null = null
    if (opts.delta) {
      const prev = await tx.one(`SELECT id FROM builds WHERE project_id=$1 AND status IN ('succeeded','partial') ORDER BY created_at DESC LIMIT 1`, [project.id])
      parent = prev?.id ?? null
    }
    await tx.query(
      `INSERT INTO builds (id, project_id, requirement_set_id, number, status, plan_state, require_plan_approval, scenario, stack_profile, budgets, started_by, parent_build_id, engine_version)
       VALUES ($1,$2,$3,$4,'planning','pending',$5,$6,$7,$8::jsonb,$9,$10,$11)`,
      [id, project.id, set.id, n, opts.requirePlanApproval ?? t.workspace.requirePlanApproval, scenario, project.stackProfile, JSON.stringify(budgets), actor.id, parent, ENGINE_VERSION],
    )
    await tx.query('INSERT INTO usage_counters (workspace_id, period, builds) VALUES ($1,$2,1) ON CONFLICT (workspace_id, period) DO UPDATE SET builds = usage_counters.builds + 1', [t.workspace.id, period()])
    await tx.query(`INSERT INTO build_events (build_id, seq, type, payload) VALUES ($1,0,'build.created',$2::jsonb)`, [id, JSON.stringify({ number: n, requirementVersion: set.version, scenario, delta: Boolean(parent), by: actor.id })])
    await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'build.start', target: id, detail: { number: n, delta: Boolean(parent) } }, tx)
  })
  if (opts.autoRun !== false) void kickBuild(id)
  return id
}

export interface BuildRow {
  id: string; projectId: string; number: number; status: string; planState: string; paused: boolean; scenario: string; stackProfile: string
  spentTokens: number; spentCostMicros: number; sandboxSeconds: number; baseCommit: string | null; headCommit: string | null; repairCycles: number
  createdAt: Date; finishedAt: Date | null; result: any; requirementSetId: string; budgets: Budgets; parentBuildId: string | null; cancelReason: string | null; leaseOwner: string | null
}
const toBuild = (r: any): BuildRow => ({ id: r.id, projectId: r.project_id, number: r.number, status: r.status, planState: r.plan_state, paused: r.paused, scenario: r.scenario, stackProfile: r.stack_profile, spentTokens: Number(r.spent_tokens), spentCostMicros: Number(r.spent_cost_micros), sandboxSeconds: r.sandbox_seconds, baseCommit: r.base_commit, headCommit: r.head_commit, repairCycles: r.repair_cycles, createdAt: r.created_at, finishedAt: r.finished_at, result: r.result, requirementSetId: r.requirement_set_id, budgets: { ...DEFAULT_BUDGETS, ...r.budgets }, parentBuildId: r.parent_build_id, cancelReason: r.cancel_reason, leaseOwner: r.lease_owner })

/** Builds are always looked up through the project of the caller's workspace: another workspace's id is a 404. */
export async function getBuild(t: Tenant, buildId: string): Promise<BuildRow & { projectSlug: string; projectName: string; repoId: string }> {
  const r = await q.one('SELECT b.*, p.slug AS project_slug, p.name AS project_name, p.repo_id FROM builds b JOIN projects p ON p.id=b.project_id WHERE b.id=$1 AND p.workspace_id=$2', [buildId, t.workspace.id])
  if (!r) throw new DomainError('NOT_FOUND', 'Build not found.')
  return { ...toBuild(r), projectSlug: r.project_slug, projectName: r.project_name, repoId: r.repo_id }
}

export async function listBuilds(workspaceId: string, opts: { projectId?: string; limit?: number } = {}) {
  return q.rows(
    `SELECT b.id, b.number, b.status, b.plan_state, b.created_at, b.finished_at, b.spent_tokens, b.spent_cost_micros, b.sandbox_seconds, b.scenario, p.slug AS project_slug, p.name AS project_name,
            (SELECT count(*)::int FROM tasks t WHERE t.build_id=b.id) AS tasks, (SELECT count(*)::int FROM tasks t WHERE t.build_id=b.id AND t.status='done') AS tasks_done
       FROM builds b JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 ${opts.projectId ? 'AND b.project_id=$3' : ''} ORDER BY b.created_at DESC LIMIT $2`,
    opts.projectId ? [workspaceId, opts.limit ?? 100, opts.projectId] : [workspaceId, opts.limit ?? 100])
}

export const listTasks = (buildId: string) =>
  q.rows(`SELECT id, key, title, kind, owner_agent, status, blocked_by, acceptance, requirement_refs, decision_keys, allowed_paths, attempt, round, carried, failure, estimate_tokens, params FROM tasks WHERE build_id=$1 ORDER BY position, key`, [buildId])

export const listChangeSets = (buildId: string) =>
  q.rows(`SELECT cs.*, t.key AS task_key, t.title AS task_title, (SELECT verdict FROM reviews r WHERE r.change_set_id=cs.id ORDER BY created_at DESC LIMIT 1) AS verdict
            FROM change_sets cs JOIN tasks t ON t.id=cs.task_id WHERE cs.build_id=$1 ORDER BY cs.created_at`, [buildId])

export async function getChangeSetDetail(t: Tenant, buildId: string, csId: string) {
  const b = await getBuild(t, buildId)
  const cs = await getChangeSet(csId)
  if (!cs || cs.buildId !== b.id) throw new DomainError('NOT_FOUND', 'Change set not found.')
  const files = await loadChangeFiles(b.repoId, csId)
  const reviews = await q.rows('SELECT id, reviewer_agent, prompt_hash, round, verdict, findings, created_at FROM reviews WHERE change_set_id=$1 ORDER BY created_at', [csId])
  const task = await q.one('SELECT key, title, owner_agent, status FROM tasks WHERE id=$1', [cs.taskId])
  return { build: b, cs, task, diffs: diffFor(files), reviews, files: files.map((f) => ({ path: f.path, op: f.op })) }
}

export async function getVerification(buildId: string) {
  const runs = await q.rows(`SELECT id, status, commit_hash, started_at, finished_at, backend, resources FROM sandbox_runs WHERE build_id=$1 AND purpose='verify' ORDER BY started_at DESC`, [buildId])
  const out = []
  for (const r of runs) {
    const checks = await q.rows('SELECT id, name, status, duration_ms, output, summary FROM verification_checks WHERE sandbox_run_id=$1 ORDER BY created_at', [r.id])
    const tests = await q.rows('SELECT t.check_id, t.name, t.status, t.message, t.requirement_ref FROM test_results t JOIN verification_checks c ON c.id=t.check_id WHERE c.sandbox_run_id=$1 ORDER BY t.name', [r.id])
    out.push({ run: r, checks: checks.map((c) => ({ ...c, tests: tests.filter((x) => x.check_id === c.id) })) })
  }
  return out
}

export const getBuildReport = (buildId: string) => buildReport(buildId)

export async function listEventsFor(buildId: string, after = 0, limit = 400) {
  return q.rows('SELECT seq, type, task_id, agent_ref, category, payload, created_at FROM build_events WHERE build_id=$1 AND seq>$2 ORDER BY seq LIMIT $3', [buildId, after, limit])
}

export async function listDecisions(buildId: string, projectId: string) {
  return q.rows(`SELECT id, key, value, rationale, status, set_by, created_at FROM architecture_decisions WHERE project_id=$1 AND (build_id=$2) ORDER BY created_at, key`, [projectId, buildId])
}

const PERM: Record<CommandKind, 'start_build' | 'approve_plan' | 'edit_spec' | 'approve'> = { pause: 'start_build', resume: 'start_build', cancel: 'start_build', approve_plan: 'approve_plan', reject_plan: 'approve_plan', edit_decision: 'edit_spec', human_decision: 'approve' }

/** Commands go through a table; the orchestrator applies them at safe points between tasks. The API answers 202. */
export async function issueCommand(t: Tenant, actor: User, buildId: string, kind: CommandKind, payload: Record<string, unknown> = {}) {
  const b = await getBuild(t, buildId)
  if (!t.can(PERM[kind])) throw new DomainError('FORBIDDEN', kind === 'human_decision' ? 'Only reviewers, admins and owners can decide on change sets.' : 'Your role cannot do that.')
  if (!ACTIVE_STATUSES.includes(b.status)) throw new DomainError('INVALID_STATE', `The build is ${b.status.replace('_', ' ')}.`, { code: 'build_finished' })
  if (kind === 'approve_plan' || kind === 'reject_plan') { if (b.planState !== 'awaiting_approval') throw new DomainError('INVALID_STATE', 'The plan is not waiting for approval.', { code: 'not_awaiting_plan' }) }
  if (kind === 'pause' && b.paused) throw new DomainError('INVALID_STATE', 'The build is already paused.')
  if (kind === 'resume' && !b.paused) throw new DomainError('INVALID_STATE', 'The build is not paused.')
  if (kind === 'edit_decision') {
    const key = String(payload.key ?? ''), value = String(payload.value ?? '').trim()
    if (!['storage', 'id_format'].includes(key)) throw new DomainError('VALIDATION', 'Only the storage and id_format decisions can be edited.', { field: 'key' })
    const allowed = key === 'storage' ? ['file', 'memory'] : ['uuid', 'sequence']
    if (!allowed.includes(value)) throw new DomainError('VALIDATION', `Allowed values: ${allowed.join(', ')}.`, { field: 'value' })
    if (!b.paused && b.status !== 'building' && b.status !== 'repairing') throw new DomainError('INVALID_STATE', 'Decisions can be edited while the build is building or paused.')
  }
  if (kind === 'human_decision') {
    const cs = await getChangeSet(String(payload.changeSetId ?? ''))
    if (!cs || cs.buildId !== b.id) throw new DomainError('NOT_FOUND', 'Change set not found.')
    if (cs.status === 'stale') throw new DomainError('CONFLICT', 'The change set is stale: its base moved. It is rebased by a merge task.', { code: 'stale_base' })
    if (cs.status !== 'in_review') throw new DomainError('CONFLICT', `The change set is ${cs.status}; nothing to decide.`, { code: 'not_in_review' })
    if (!['approve', 'reject', 'request_changes'].includes(String(payload.decision))) throw new DomainError('VALIDATION', 'Decision must be approve, reject or request_changes.', { field: 'decision' })
  }
  const id = newId('cmd')
  await q.exec('INSERT INTO build_commands (id, build_id, kind, payload, issued_by) VALUES ($1,$2,$3,$4::jsonb,$5)', [id, buildId, kind, JSON.stringify(payload), actor.id])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: `build.${kind}`, target: buildId, detail: payload })
  void kickBuild(buildId)
  return id
}

// ---- plan editing (before approval) -------------------------------------------------------------------------------------------

async function planGuard(t: Tenant, buildId: string) {
  if (!t.can('approve_plan')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can edit the plan.')
  const b = await getBuild(t, buildId)
  if (b.planState !== 'awaiting_approval') throw new DomainError('INVALID_STATE', 'The plan can only be edited while it waits for approval.', { code: 'not_awaiting_plan' })
  return b
}

/** Remove a task before approval. Tasks that depend on it must be removed too (`cascade`), otherwise the request is refused. */
export async function removeTask(t: Tenant, actor: User, buildId: string, taskKey: string, cascade = false) {
  const b = await planGuard(t, buildId)
  return withTx(async (tx) => {
    const tasks = await tx.rows('SELECT id, key, blocked_by FROM tasks WHERE build_id=$1 FOR UPDATE', [buildId])
    const target = tasks.find((x) => x.key === taskKey)
    if (!target) throw new DomainError('NOT_FOUND', 'Task not found.')
    const down = new Set<string>([target.id])
    for (let grew = true; grew;) { grew = false; for (const x of tasks) if (!down.has(x.id) && (x.blocked_by as string[]).some((d) => down.has(d))) { down.add(x.id); grew = true } }
    if (down.size > 1 && !cascade) throw new DomainError('CONFLICT', `Other tasks depend on ${taskKey}: ${tasks.filter((x) => down.has(x.id) && x.id !== target.id).map((x) => x.key).join(', ')}.`, { code: 'has_dependents', dependents: tasks.filter((x) => down.has(x.id) && x.id !== target.id).map((x) => x.key) })
    await tx.query('DELETE FROM tasks WHERE id = ANY($1)', [[...down]])
    await tx.query(`UPDATE tasks SET blocked_by = array_remove(blocked_by, $2) WHERE build_id=$1`, [buildId, target.id])
    await tx.query(`UPDATE tasks SET status='ready' WHERE build_id=$1 AND status='blocked' AND cardinality(blocked_by)=0`, [buildId])
    await tx.query(`INSERT INTO build_events (build_id, seq, type, payload) SELECT $1, last_seq+1, 'plan.task_removed', $2::jsonb FROM builds WHERE id=$1`, [buildId, JSON.stringify({ task: taskKey, removed: down.size, by: actor.id })])
    await tx.query('UPDATE builds SET last_seq=last_seq+1 WHERE id=$1', [buildId])
    await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'plan.remove_task', target: buildId, detail: { task: taskKey, removed: down.size } }, tx)
    return { removed: down.size, build: b.id }
  })
}

export async function editTask(t: Tenant, actor: User, buildId: string, taskKey: string, patch: { title?: string; acceptance?: string[] }) {
  await planGuard(t, buildId)
  const title = patch.title?.trim()
  if (title !== undefined && (title.length < 3 || title.length > 120)) throw new DomainError('VALIDATION', 'A task title is 3 to 120 characters.', { field: 'title' })
  const acc = patch.acceptance?.map((a) => a.trim()).filter(Boolean)
  if (acc && (!acc.length || acc.length > 8)) throw new DomainError('VALIDATION', 'A task needs 1 to 8 acceptance checks.', { field: 'acceptance' })
  const r = await q.one(`UPDATE tasks SET title=COALESCE($3,title), acceptance=COALESCE($4::jsonb,acceptance) WHERE build_id=$1 AND key=$2 RETURNING id`, [buildId, taskKey, title ?? null, acc ? JSON.stringify(acc) : null])
  if (!r) throw new DomainError('NOT_FOUND', 'Task not found.')
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'plan.edit_task', target: buildId, detail: { task: taskKey } })
}

/** Validator view of the current plan (used on the Plan tab). */
export async function checkPlan(buildId: string, requirementSetId: string) {
  const tasks = await listTasks(buildId)
  const byId = new Map(tasks.map((x) => [x.id as string, x.key as string]))
  const reqs = await q.rows('SELECT ref, kind FROM requirements WHERE set_id=$1', [requirementSetId])
  return validatePlan(tasks.map((x) => ({ key: x.key, dependsOn: (x.blocked_by as string[]).map((i) => byId.get(i)!).filter(Boolean), acceptance: x.acceptance, ownerAgent: x.owner_agent, kind: x.kind, requirementRefs: x.requirement_refs, allowedPaths: x.allowed_paths })), reqs)
}

export { getSet }
