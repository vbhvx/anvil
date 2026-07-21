import { createHash } from 'node:crypto'
import { q, withTx, type Tx } from '@/lib/db'
import { newId } from '@/lib/ids'
import { DomainError } from '@/lib/errors'
import { planOf, type PlanKey } from '@/lib/plans'
import { audit } from '@/lib/audit'
import type { AppModel, FileWrite, SmokeCheck, TaskDraft } from '../agents/model'
import { promptHashOf } from '../agents/mock'
import { modelFromRequirements, validatePlan } from '../agents/plan'
import { PROMPT_VERSIONS, ProviderError, type Finding, type LlmProvider } from '../agents/protocol'
import { pyScaffoldFiles } from '../agents/templates/py'
import { scaffoldFiles } from '../agents/templates/ts'
import { commitScaffold, getChangeSet, headOf, loadChangeFiles, mergeChangeSet, storeChangeSet } from '../repo/changesets'
import { snapshot } from '../repo/store'
import { validateChangeSet } from '../repo/validate'
import { type SandboxProvider, type SandboxRun } from '../sandbox/local'
import { runVerification, type CheckResult } from '../sandbox/verify'
import { notifyWorkspace } from '@/modules/notifications'
import { buildContext } from './context'
import { appendEvent, fenced, LeaseLostError, type EventInput, type FailureCategory } from './events'
import { AgentGateway, BudgetExceededError, DEFAULT_BUDGETS, type Budgets } from './gateway'
import { acquireLease, heartbeat, releaseLease, type Lease, DEFAULT_LEASE_MS } from './lease'
import { buildReport } from './report'

/** Recorded on every build so a replay or a regression can be tied to the engine that ran it. */
export const ENGINE_VERSION = '1'
export const ACTIVE = ['planning', 'building', 'assembling', 'verifying', 'repairing'] as const
export const isTerminal = (s: string) => !(ACTIVE as readonly string[]).includes(s)

export interface RunnerDeps {
  provider: LlmProvider
  sandbox: SandboxProvider
  owner?: string
  leaseMs?: number
  /** Take the lease even if another owner holds it (test and operator takeover). */
  force?: boolean
  verifyTimeouts?: Parameters<typeof runVerification>[1]['timeouts']
  /** Called before every event is appended; a thrown error simulates a crash at that boundary. */
  crashAt?: (type: string, n: number) => void
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
}

export type RunOutcome = 'finished' | 'paused' | 'awaiting_plan_approval' | 'lease_lost' | 'not_acquired'

/** Thrown by a test's `crashAt` hook to simulate the process dying: it must never be turned into a task failure. */
const isCrash = (e: unknown) => (e as { name?: string } | null)?.name === 'SimulatedCrash'
class CancelledError extends Error {}
class EscalatedError extends Error {}
class TaskFailure extends Error { constructor(msg: string, readonly category: FailureCategory) { super(msg) } }

const activeSandboxes = new Map<string, Set<SandboxRun>>()
/** Cancel any sandbox run of this build that is executing in this process. */
export function cancelSandboxes(buildId: string) { for (const r of activeSandboxes.get(buildId) ?? []) r.cancel() }

interface TaskRow { id: string; key: string; title: string; kind: string; ownerAgent: string; status: string; blockedBy: string[]; acceptance: string[]; requirementRefs: string[]; decisionKeys: string[]; allowedPaths: string[]; params: Record<string, unknown>; attempt: number; carried: boolean }
const toTask = (r: any): TaskRow => ({ id: r.id, key: r.key, title: r.title, kind: r.kind, ownerAgent: r.owner_agent, status: r.status, blockedBy: r.blocked_by, acceptance: r.acceptance, requirementRefs: r.requirement_refs, decisionKeys: r.decision_keys, allowedPaths: r.allowed_paths, params: r.params, attempt: r.attempt, carried: r.carried })

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)

class Mutex {
  private tail: Promise<void> = Promise.resolve()
  run<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.tail.then(fn, fn)
    this.tail = r.then(() => undefined, () => undefined)
    return r
  }
}

export async function runBuild(buildId: string, deps: RunnerDeps): Promise<RunOutcome> {
  const owner = deps.owner ?? `orch-${process.pid}-${Math.random().toString(36).slice(2, 7)}`
  const lease = await acquireLease(buildId, owner, deps.leaseMs ?? DEFAULT_LEASE_MS, deps.force)
  if (!lease) return 'not_acquired'
  const r = new BuildRunner(lease, deps)
  try {
    return await r.run()
  } catch (e) {
    if (e instanceof LeaseLostError) return 'lease_lost'
    throw e
  } finally {
    await releaseLease(lease).catch(() => {})
  }
}

class BuildRunner {
  private gw: AgentGateway
  private merges = new Mutex()
  private events = 0
  private repoId!: string
  private projectId!: string
  private workspaceId!: string
  private plan!: PlanKey
  private project!: { name: string; stackProfile: string; spec: string }
  private answers: Record<string, string> = {}
  private setId!: string
  private budgets!: Budgets
  private conflicts = 0
  private sleep: (ms: number) => Promise<void>

  constructor(private L: Lease, private deps: RunnerDeps) {
    this.gw = new AgentGateway(deps.provider, { sleep: deps.sleep })
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  // ---- plumbing -------------------------------------------------------------------------------------------------------

  private async emit(e: EventInput, tx?: Tx) {
    this.deps.crashAt?.(e.type, ++this.events)
    if (tx) await appendEvent(tx, this.L.buildId, this.L.epoch, e)
    else await fenced(this.L.buildId, this.L.epoch, (t) => appendEvent(t, this.L.buildId, this.L.epoch, e))
  }
  private scope(task: TaskRow | null, agentRef: string) { return { buildId: this.L.buildId, epoch: this.L.epoch, taskId: task?.id ?? null, agentRef } }
  private async build() { return (await q.one('SELECT * FROM builds WHERE id=$1', [this.L.buildId]))! }
  private async hb() { await heartbeat(this.L, this.deps.leaseMs ?? DEFAULT_LEASE_MS) }

  private async load() {
    const b = await this.build()
    const p = await q.one('SELECT p.*, w.plan, w.id AS wid FROM projects p JOIN workspaces w ON w.id=p.workspace_id WHERE p.id=$1', [b.project_id])
    const set = await q.one('SELECT id, answers FROM requirement_sets WHERE id=$1', [b.requirement_set_id])
    this.repoId = p.repo_id; this.projectId = p.id; this.workspaceId = p.wid; this.plan = p.plan
    this.project = { name: p.name, stackProfile: b.stack_profile, spec: p.spec_text }
    this.answers = set.answers ?? {}
    this.setId = set.id
    this.budgets = { ...DEFAULT_BUDGETS, ...b.budgets }
    return b
  }

  private async tasks(): Promise<TaskRow[]> { return (await q.rows('SELECT * FROM tasks WHERE build_id=$1 ORDER BY position, key', [this.L.buildId])).map(toTask) }

  private async ctxFor(task: TaskRow | null, head: string | null, extraPaths: string[] = []) {
    return withTx((tx) => buildContext({ tx, repoId: this.repoId, project: this.project, answers: this.answers, buildId: this.L.buildId, projectId: this.projectId, requirementSetId: this.setId, head, task: task ? { id: task.id, key: task.key, allowedPaths: task.allowedPaths, dependsOn: task.blockedBy.length ? [] : [], requirementRefs: task.requirementRefs } : undefined, extraPaths }), { readOnly: true })
  }
  private async ctxWithDeps(task: TaskRow, all: TaskRow[], head: string | null, extraPaths: string[] = []) {
    const byId = new Map(all.map((t) => [t.id, t.key]))
    return withTx((tx) => buildContext({ tx, repoId: this.repoId, project: this.project, answers: this.answers, buildId: this.L.buildId, projectId: this.projectId, requirementSetId: this.setId, head, task: { id: task.id, key: task.key, allowedPaths: task.allowedPaths, dependsOn: task.blockedBy.map((i) => byId.get(i)!).filter(Boolean), requirementRefs: task.requirementRefs }, extraPaths }), { readOnly: true })
  }

  private async model(): Promise<AppModel> {
    const reqs = await q.rows('SELECT ref, kind, statement, acceptance FROM requirements WHERE set_id=$1 ORDER BY position', [this.setId])
    return modelFromRequirements(this.project.spec, this.answers, reqs)
  }

  // ---- main loop --------------------------------------------------------------------------------------------------------

  async run(): Promise<RunOutcome> {
    await this.load()
    await this.recover()
    for (;;) {
      await this.hb()
      await this.consumeCommands(0)
      const b = await this.load()
      if (isTerminal(b.status)) return 'finished'
      if (b.paused) { await this.emitOnce('build.paused.observed'); return 'paused' }
      try {
        if (b.status === 'planning') {
          if (b.plan_state === 'pending') await this.doPlanning(b)
          const cur = await this.build()
          if (cur.plan_state === 'awaiting_approval') return 'awaiting_plan_approval'
          if (cur.plan_state === 'approved') await this.setStatus('building', { type: 'build.started' })
          continue
        }
        if (b.status === 'building' || b.status === 'repairing') { await this.doBuilding(b); continue }
        if (b.status === 'assembling') { await this.doAssembling(); continue }
        if (b.status === 'verifying') { await this.doVerifying(b); continue }
      } catch (e) {
        if (e instanceof LeaseLostError || isCrash(e)) throw e
        if (e instanceof CancelledError) continue
        if (e instanceof EscalatedError) continue
        if (e instanceof BudgetExceededError) { await this.finish('budget_exceeded', { reason: e.what }); return 'finished' }
        await this.finish('failed', { reason: (e as Error).message, category: (e as { extra?: { category?: string } }).extra?.category ?? 'infrastructure' })
        return 'finished'
      }
    }
  }

  private seenOnce = new Set<string>()
  private async emitOnce(type: string) { if (!this.seenOnce.has(type)) { this.seenOnce.add(type); await this.emit({ type }) } }

  private async setStatus(status: string, ev: EventInput, extra: Record<string, unknown> = {}) {
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query('UPDATE builds SET status=$2 WHERE id=$1', [this.L.buildId, status])
      this.deps.crashAt?.(ev.type, ++this.events)
      await appendEvent(tx, this.L.buildId, this.L.epoch, { ...ev, payload: { status, ...extra, ...(ev.payload ?? {}) } })
    })
  }

  /** After a takeover: work that was in flight on the dead orchestrator goes back to ready; approved change sets are merged. */
  private async recover() {
    // a verification run left open by a dead orchestrator can never finish: close it so a new one can start
    await fenced(this.L.buildId, this.L.epoch, async (tx) => { await tx.query(`UPDATE sandbox_runs SET status='cancelled', kill_reason='orchestrator_lost', finished_at=now() WHERE build_id=$1 AND status IN ('starting','running')`, [this.L.buildId]) })
    const stale = await q.rows(`SELECT id FROM tasks WHERE build_id=$1 AND status IN ('running','in_review')`, [this.L.buildId])
    const b = await this.build()
    if (!stale.length || b.status === 'planning') return
    const escalated = await q.rows(`SELECT t.id FROM tasks t WHERE t.build_id=$1 AND t.status='in_review' AND (t.failure='escalated')`, [this.L.buildId])
    const keep = new Set(escalated.map((r) => r.id as string))
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      const ids = stale.map((r) => r.id as string).filter((i) => !keep.has(i))
      if (!ids.length) return
      await tx.query(`UPDATE change_sets SET status='superseded' WHERE task_id = ANY($1) AND status IN ('proposed','in_review')`, [ids])
      await tx.query(`UPDATE tasks SET status='ready', failure=NULL WHERE id = ANY($1)`, [ids])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'recovery.replayed', payload: { tasks: ids.length } })
    })
    const approved = await q.rows(`SELECT id, task_id FROM change_sets WHERE build_id=$1 AND status='approved'`, [this.L.buildId])
    for (const cs of approved) {
      const res = await mergeChangeSet(this.repoId, cs.id, 'anvil:assembler')
      if (res.ok) await fenced(this.L.buildId, this.L.epoch, async (tx) => {
        await tx.query(`UPDATE tasks SET status='done', finished_at=now() WHERE id=$1`, [cs.task_id])
        await tx.query('UPDATE builds SET head_commit=$2 WHERE id=$1', [this.L.buildId, res.commit])
        await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'changeset.merged', taskId: cs.task_id, payload: { changeSet: cs.id, commit: res.commit, recovered: true } })
      })
    }
  }

  // ---- commands ---------------------------------------------------------------------------------------------------------------

  private async consumeCommands(activeWorkers: number) {
    const cmds = await q.rows('SELECT * FROM build_commands WHERE build_id=$1 AND consumed_at IS NULL ORDER BY created_at, id', [this.L.buildId])
    for (const c of cmds) {
      if ((c.kind === 'edit_decision' || c.kind === 'human_decision') && activeWorkers > 0) continue // applied between tasks
      await this.applyCommand(c)
    }
  }

  private async applyCommand(c: { id: string; kind: string; payload: any; issued_by: string | null }) {
    const done = (tx: Tx) => tx.query('UPDATE build_commands SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL', [c.id])
    const actor = c.issued_by
    switch (c.kind) {
      case 'pause':
        await fenced(this.L.buildId, this.L.epoch, async (tx) => { await tx.query('UPDATE builds SET paused=true WHERE id=$1', [this.L.buildId]); await done(tx); await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'build.paused', payload: { by: actor } }) })
        break
      case 'resume':
        await fenced(this.L.buildId, this.L.epoch, async (tx) => { await tx.query(`UPDATE builds SET paused=false, result = COALESCE(result,'{}'::jsonb) - 'pause_reason' WHERE id=$1`, [this.L.buildId]); await done(tx); await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'build.resumed', payload: { by: actor } }) })
        break
      case 'cancel':
        await this.cancel(String(c.payload?.reason ?? 'user'), c.id, actor)
        break
      case 'approve_plan':
        await fenced(this.L.buildId, this.L.epoch, async (tx) => {
          const r = await tx.one(`UPDATE builds SET plan_state='approved' WHERE id=$1 AND plan_state='awaiting_approval' RETURNING id`, [this.L.buildId])
          await done(tx)
          if (r) await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'plan.approved', payload: { by: actor } })
        })
        break
      case 'reject_plan':
        await this.cancel('plan_rejected', c.id, actor)
        break
      case 'edit_decision': await this.editDecision(c); break
      case 'human_decision': await this.humanDecision(c); break
      default:
        await fenced(this.L.buildId, this.L.epoch, async (tx) => { await done(tx) })
    }
  }

  private async cancel(reason: string, commandId: string | null, by: string | null) {
    cancelSandboxes(this.L.buildId)
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`UPDATE builds SET status='cancelled', cancel_reason=$2, finished_at=now(), paused=false WHERE id=$1 AND status IN ('planning','building','assembling','verifying','repairing')`, [this.L.buildId, reason])
      await tx.query(`UPDATE tasks SET status='cancelled' WHERE build_id=$1 AND status NOT IN ('done','failed','removed')`, [this.L.buildId])
      await tx.query(`UPDATE change_sets SET status='stale' WHERE build_id=$1 AND status IN ('proposed','in_review','approved')`, [this.L.buildId])
      await tx.query(`UPDATE sandbox_runs SET status='cancelled', finished_at=now(), kill_reason='cancelled' WHERE build_id=$1 AND status IN ('starting','running')`, [this.L.buildId])
      await tx.query(`UPDATE previews SET status='stopped' WHERE build_id=$1 AND status IN ('starting','running')`, [this.L.buildId])
      if (commandId) await tx.query('UPDATE build_commands SET consumed_at=now() WHERE id=$1', [commandId])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'build.cancelled', category: 'user', payload: { reason, by } })
    })
  }

  private async editDecision(c: { id: string; payload: any; issued_by: string | null }) {
    const { key, value } = c.payload as { key: string; value: string }
    const tasks = await this.tasks()
    const impacted = tasks.filter((t) => t.decisionKeys.includes(key) && ['done', 'ready', 'blocked'].includes(t.status))
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      const cur = await tx.one(`SELECT id FROM architecture_decisions WHERE project_id=$1 AND key=$2 AND status='active' AND (build_id IS NULL OR build_id=$3) ORDER BY created_at DESC LIMIT 1`, [this.projectId, key, this.L.buildId])
      if (cur) await tx.query(`UPDATE architecture_decisions SET status='superseded' WHERE id=$1`, [cur.id])
      await tx.query('INSERT INTO architecture_decisions (id, project_id, build_id, key, value, rationale, supersedes, set_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [newId('dec'), this.projectId, this.L.buildId, key, value, 'Edited by a person during the build.', cur?.id ?? null, c.issued_by ?? 'user'])
      const redo = impacted.filter((t) => t.status === 'done')
      for (const t of redo) await tx.query(`UPDATE tasks SET status=CASE WHEN EXISTS (SELECT 1 FROM tasks d WHERE d.id = ANY(tasks.blocked_by) AND d.status<>'done') THEN 'blocked' ELSE 'ready' END, carried=false, finished_at=NULL WHERE id=$1`, [t.id])
      await tx.query(`UPDATE builds SET status=CASE WHEN status IN ('assembling','verifying') AND $2 THEN 'building' ELSE status END WHERE id=$1`, [this.L.buildId, redo.length > 0])
      await tx.query('UPDATE build_commands SET consumed_at=now() WHERE id=$1', [c.id])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'decision.edited', payload: { key, value, by: c.issued_by, regenerate: redo.map((t) => t.key) } })
    })
  }

  private async humanDecision(c: { id: string; payload: any; issued_by: string | null }) {
    const { changeSetId, decision, comment } = c.payload as { changeSetId: string; decision: 'approve' | 'reject' | 'request_changes'; comment?: string }
    const cs = await getChangeSet(changeSetId)
    const consume = (tx: Tx) => tx.query('UPDATE build_commands SET consumed_at=now() WHERE id=$1', [c.id])
    if (!cs || cs.buildId !== this.L.buildId || cs.status !== 'in_review') { await fenced(this.L.buildId, this.L.epoch, async (tx) => { await consume(tx) }); return }
    const task = (await q.one('SELECT * FROM tasks WHERE id=$1', [cs.taskId]))!
    if (decision === 'approve') {
      await fenced(this.L.buildId, this.L.epoch, async (tx) => {
        await tx.query(`UPDATE change_sets SET status='approved', human_decision='approve', decided_by=$2 WHERE id=$1`, [changeSetId, c.issued_by])
        await tx.query(`INSERT INTO reviews (id, change_set_id, reviewer_agent, prompt_hash, round, verdict, findings) VALUES ($1,$2,$3,$4,$5,'approve',$6::jsonb)`, [newId('rev'), changeSetId, `human:${c.issued_by ?? 'unknown'}`, 'human', cs.round, JSON.stringify([{ severity: 'info', path: null, line: null, message: comment ?? 'Approved by a human reviewer.', requirementRef: null }])])
        await consume(tx)
        await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'review.human_decision', taskId: task.id, payload: { changeSet: changeSetId, decision, by: c.issued_by } })
      })
      await this.finishMerge(toTask(task), changeSetId)
    } else if (decision === 'reject') {
      await fenced(this.L.buildId, this.L.epoch, async (tx) => {
        await tx.query(`UPDATE change_sets SET status='rejected', human_decision='reject', decided_by=$2 WHERE id=$1`, [changeSetId, c.issued_by])
        await tx.query(`UPDATE tasks SET status='failed', failure='rejected by a human reviewer', finished_at=now() WHERE id=$1`, [task.id])
        await consume(tx)
        await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'review.human_decision', taskId: task.id, payload: { changeSet: changeSetId, decision, by: c.issued_by, comment } })
      })
      await this.cascadeFailure(task.id)
    } else {
      await fenced(this.L.buildId, this.L.epoch, async (tx) => {
        await tx.query(`UPDATE change_sets SET status='rejected', human_decision='request_changes', decided_by=$2 WHERE id=$1`, [changeSetId, c.issued_by])
        await tx.query(`UPDATE tasks SET status='ready', failure=NULL, params = params || $2::jsonb WHERE id=$1`, [task.id, JSON.stringify({ humanComment: comment ?? 'A reviewer asked for changes.' })])
        await consume(tx)
        await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'review.human_decision', taskId: task.id, payload: { changeSet: changeSetId, decision, by: c.issued_by, comment } })
      })
    }
    await fenced(this.L.buildId, this.L.epoch, async (tx) => { await tx.query(`UPDATE builds SET paused=false, result = COALESCE(result,'{}'::jsonb) - 'pause_reason' WHERE id=$1 AND (result->>'pause_reason')='escalation'`, [this.L.buildId]) })
  }

  // ---- planning ------------------------------------------------------------------------------------------------------------------

  private async doPlanning(b: any) {
    const reqs = await q.rows('SELECT ref, kind, statement, acceptance FROM requirements WHERE set_id=$1 ORDER BY position', [this.setId])
    const ctx = await this.ctxFor(null, null)
    const scenario = b.scenario
    await this.emit({ type: 'architecture.started', agent: 'architect' })
    const arch = await this.gw.call(this.scope(null, 'architect'), 'architect', { scenario }, ctx)
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`UPDATE architecture_decisions SET status='superseded' WHERE project_id=$1 AND status='active' AND (build_id IS NULL OR build_id<>$2)`, [this.projectId, this.L.buildId])
      for (const d of arch.decisions) await tx.query('INSERT INTO architecture_decisions (id, project_id, build_id, key, value, rationale, set_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [newId('dec'), this.projectId, this.L.buildId, d.key, d.value, d.rationale, 'architect'])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'architecture.proposed', agent: 'architect', payload: { decisions: arch.decisions.map((d) => `${d.key}=${d.value}`) } })
    })
    const ctx2 = await this.ctxFor(null, null)
    const maxTasks = Math.min(planOf(this.plan).maxTasks, 60)
    let tasks: TaskDraft[] = []
    let problems: ReturnType<typeof validatePlan> = []
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.emit({ type: 'planning.started', agent: 'planner', payload: { attempt: attempt + 1 } })
      const out = await this.gw.call(this.scope(null, 'planner'), 'planner', { scenario, maxTasks, problems: problems.map((p) => p.message) }, ctx2)
      tasks = out.tasks as TaskDraft[]
      problems = validatePlan(tasks, reqs.map((r) => ({ ref: r.ref as string, kind: r.kind as string })), maxTasks)
      if (!problems.some((p) => p.level === 'error')) break
      await this.emit({ type: 'plan.rejected_by_validator', agent: 'planner', category: 'model', payload: { problems: problems.map((p) => p.message) } })
    }
    if (problems.some((p) => p.level === 'error')) throw new DomainError('VALIDATION', 'The planner could not produce a valid task graph: ' + problems.filter((p) => p.level === 'error').map((p) => p.message).join(' '), { category: 'model' })
    const delta = b.parent_build_id ? await this.deltaPlan(b.parent_build_id, tasks, reqs) : null
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      const ids = new Map(tasks.map((t) => [t.key, newId('tsk')]))
      let pos = 0
      for (const t of tasks) {
        const carried = delta?.carried.has(t.key) ?? false
        const status = carried ? 'done' : t.dependsOn.length === 0 ? 'ready' : 'blocked'
        await tx.query(
          `INSERT INTO tasks (id, build_id, key, title, kind, owner_agent, status, blocked_by, acceptance, requirement_refs, decision_keys, allowed_paths, params, estimate_tokens, position, carried)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13::jsonb,$14,$15,$16)`,
          [ids.get(t.key), this.L.buildId, t.key, t.title, t.kind, t.ownerAgent, status, t.dependsOn.map((d) => ids.get(d)!), JSON.stringify(t.acceptance), t.requirementRefs, t.decisionKeys, t.allowedPaths, JSON.stringify(t.params), t.estimateTokens, pos++, carried],
        )
      }
      // tasks whose dependencies are all carried can start at once
      await tx.query(`UPDATE tasks SET status='ready' WHERE build_id=$1 AND status='blocked' AND NOT EXISTS (SELECT 1 FROM tasks d WHERE d.id = ANY(tasks.blocked_by) AND d.status<>'done')`, [this.L.buildId])
      const approval = b.require_plan_approval
      await tx.query(`UPDATE builds SET plan_state=$2 WHERE id=$1`, [this.L.buildId, approval ? 'awaiting_approval' : 'approved'])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'plan.proposed', agent: 'planner', payload: { tasks: tasks.length, warnings: problems.map((p) => p.message), estimateTokens: tasks.reduce((n, t) => n + t.estimateTokens, 0), ...(delta ? { delta: { impacted: delta.impacted, carried: [...delta.carried] } } : {}) } })
      if (!approval) await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'plan.approved', payload: { by: 'policy:auto' } })
    })
    if (b.require_plan_approval) {
      const owners = await q.rows(`SELECT slug FROM workspaces WHERE id=$1`, [this.workspaceId])
      await notifyWorkspace(this.workspaceId, 'notify_build', { kind: 'plan_ready', title: `Plan ready for build #${b.number}`, body: 'Review the task graph and approve it to start.', link: `/app/${owners[0]!.slug}/projects/${await this.projectSlug()}/plan` }, { roles: ['owner', 'admin', 'builder'] })
    }
  }

  private async projectSlug() { return (await q.one('SELECT slug FROM projects WHERE id=$1', [this.projectId]))!.slug as string }

  /** Delta build: a task is carried over when its requirements, parameters and decisions are unchanged from the parent build. */
  private async deltaPlan(parentId: string, tasks: TaskDraft[], reqs: { ref: string; statement: string; acceptance: unknown }[]) {
    const parent = await q.one('SELECT requirement_set_id FROM builds WHERE id=$1', [parentId])
    const parentReqs = await q.rows('SELECT ref, statement, acceptance FROM requirements WHERE set_id=$1', [parent.requirement_set_id])
    const fp = (r: { statement: string; acceptance: unknown }) => hash(JSON.stringify([r.statement, r.acceptance]))
    const was = new Map(parentReqs.map((r) => [r.ref as string, fp(r)]))
    const now = new Map(reqs.map((r) => [r.ref, fp(r)]))
    const parentTasks = new Map((await q.rows('SELECT key, requirement_refs, params, status FROM tasks WHERE build_id=$1', [parentId])).map((t) => [t.key as string, t]))
    const pdec = new Map((await q.rows(`SELECT key, value FROM architecture_decisions WHERE project_id=$1 AND (build_id=$2)`, [this.projectId, parentId])).map((d) => [d.key as string, d.value as string]))
    const cdec = new Map((await q.rows(`SELECT key, value FROM architecture_decisions WHERE project_id=$1 AND status='active' AND (build_id=$2)`, [this.projectId, this.L.buildId])).map((d) => [d.key as string, d.value as string]))
    const carried = new Set<string>(), impacted: string[] = []
    for (const t of tasks) {
      const p = parentTasks.get(t.key)
      const same = p && p.status === 'done' && JSON.stringify(p.params) === JSON.stringify(t.params) && JSON.stringify([...p.requirement_refs].sort()) === JSON.stringify([...t.requirementRefs].sort()) &&
        t.requirementRefs.every((r) => was.get(r) === now.get(r)) && t.decisionKeys.every((k) => pdec.get(k) === cdec.get(k))
      if (same) carried.add(t.key); else impacted.push(t.key)
    }
    return { carried, impacted }
  }

  // ---- building ---------------------------------------------------------------------------------------------------------------------

  private async ensureScaffold() {
    const b = await this.build()
    if (b.base_commit) return b.head_commit ?? b.base_commit
    const head = await headOf(this.repoId)
    if (head) { await fenced(this.L.buildId, this.L.epoch, async (tx) => { await tx.query('UPDATE builds SET base_commit=$2, head_commit=$2 WHERE id=$1', [this.L.buildId, head.commit]) }); return head.commit }
    const m = await this.model()
    const files = this.project.stackProfile === 'fastapi' ? pyScaffoldFiles(m) : scaffoldFiles(m)
    return fenced(this.L.buildId, this.L.epoch, async (tx) => {
      const c = await commitScaffold(this.repoId, files, 'anvil:scaffold', `Scaffold ${m.name} (${this.project.stackProfile}). Machine-generated baseline that builds.`, tx)
      await tx.query('UPDATE builds SET base_commit=$2, head_commit=$2 WHERE id=$1', [this.L.buildId, c])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'scaffold.committed', agent: 'scaffold', payload: { commit: c, files: files.length } })
      return c
    })
  }

  private parallelism() {
    const p = Math.min(this.budgets.parallelism, planOf(this.plan).parallelism)
    return this.conflicts >= 2 ? 1 : p
  }

  private async promoteReady() {
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`UPDATE tasks SET status='ready' WHERE build_id=$1 AND status='blocked' AND NOT EXISTS (SELECT 1 FROM tasks d WHERE d.id = ANY(tasks.blocked_by) AND d.status<>'done')`, [this.L.buildId])
    })
  }

  private async doBuilding(b: any) {
    await this.ensureScaffold()
    const active = new Map<string, Promise<void>>()
    let fatal: unknown = null // a worker that died with a crash or a lost lease must stop the whole runner, whichever promise settles first
    for (;;) {
      if (fatal) { await Promise.allSettled([...active.values()]); throw fatal }
      await this.hb()
      await this.consumeCommands(active.size)
      const cur = await this.build()
      if (cur.status !== b.status && cur.status !== 'building' && cur.status !== 'repairing') { await Promise.allSettled([...active.values()]); return }
      if (isTerminal(cur.status)) { await Promise.allSettled([...active.values()]); return }
      if (cur.paused && !active.size) return
      if (cur.paused === false) {
        await this.promoteReady()
        const tasks = await this.tasks()
        const ready = tasks.filter((t) => t.status === 'ready' && !active.has(t.id))
        for (const t of ready) {
          if (active.size >= this.parallelism()) break
          const p = this.runTask(t).catch(async (e) => {
            if (e instanceof LeaseLostError || isCrash(e)) fatal = e
            if (e instanceof LeaseLostError || isCrash(e) || e instanceof BudgetExceededError || e instanceof CancelledError || e instanceof EscalatedError) throw e
            await this.failTask(t, e)
          }).finally(() => active.delete(t.id))
          active.set(t.id, p)
        }
        const left = (await this.tasks()).filter((t) => !['done', 'failed', 'cancelled', 'removed'].includes(t.status))
        if (!active.size && !left.some((t) => t.status === 'ready')) {
          if (left.some((t) => t.status === 'in_review')) return // escalated: waiting for a person
          await this.setStatus('assembling', { type: 'tasks.finished' })
          return
        }
      }
      if (!active.size) { await this.sleep(this.deps.pollMs ?? 50); continue }
      // wait for any worker or a short tick so commands (pause, cancel) stay responsive
      const settled = await Promise.race([...[...active.values()].map((p) => p.then(() => 'ok' as const, (e) => e as Error)), this.sleep(this.deps.pollMs ?? 100).then(() => 'tick' as const)])
      if (settled instanceof Error) {
        if (settled instanceof LeaseLostError || settled instanceof BudgetExceededError || isCrash(settled)) { await Promise.allSettled([...active.values()]); throw settled }
        if (settled instanceof CancelledError) { await Promise.allSettled([...active.values()]); return }
      }
    }
  }

  private async assertRunning() {
    const b = await q.one('SELECT status FROM builds WHERE id=$1', [this.L.buildId])
    if (!b || isTerminal(b.status)) throw new CancelledError()
    const pending = await q.one(`SELECT 1 AS x FROM build_commands WHERE build_id=$1 AND consumed_at IS NULL AND kind IN ('cancel','reject_plan') LIMIT 1`, [this.L.buildId])
    if (pending) { await this.consumeCommands(1); throw new CancelledError() }
  }

  private async failTask(t: TaskRow, e: unknown) {
    const category = e instanceof TaskFailure ? e.category : (e as { extra?: { category?: FailureCategory } }).extra?.category ?? 'model'
    const message = (e as Error).message.slice(0, 400)
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`UPDATE tasks SET status='failed', failure=$2, finished_at=now() WHERE id=$1`, [t.id, message])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'task.failed', taskId: t.id, category, payload: { key: t.key, message } })
    })
    await this.cascadeFailure(t.id)
  }

  private async cascadeFailure(taskId: string) {
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      const rows = await tx.rows(
        `WITH RECURSIVE down AS (SELECT id FROM tasks WHERE build_id=$1 AND $2 = ANY(blocked_by) UNION SELECT t.id FROM tasks t JOIN down d ON d.id = ANY(t.blocked_by) WHERE t.build_id=$1)
         UPDATE tasks SET status='cancelled', failure='a task it depends on failed' WHERE id IN (SELECT id FROM down) AND status IN ('blocked','ready') RETURNING key`, [this.L.buildId, taskId])
      if (rows.length) await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'tasks.cancelled', taskId, payload: { keys: rows.map((r) => r.key) } })
    })
  }

  // ---- one task: implement, review, merge ------------------------------------------------------------------------------------------

  private async runTask(task: TaskRow): Promise<void> {
    await this.assertRunning()
    const b = await this.build()
    const maxRounds = this.budgets.max_review_rounds
    const attempt = task.attempt + 1
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`UPDATE tasks SET status='running', attempt=$2, round=0, started_at=now(), failure=NULL WHERE id=$1`, [task.id, attempt])
      await this.deps.crashAt?.('task.started', ++this.events)
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'task.started', taskId: task.id, agent: task.ownerAgent, payload: { key: task.key, attempt } })
    })
    if (task.kind === 'repair') return this.runRepair(task, attempt)
    let findings: Finding[] = []
    const human = typeof task.params.humanComment === 'string' ? [{ severity: 'medium' as const, path: null, line: null, message: String(task.params.humanComment), requirementRef: null }] : []
    findings = human
    for (let round = 1; round <= maxRounds; round++) {
      await this.assertRunning()
      const head = (await headOf(this.repoId))!
      const all = await this.tasks()
      const ctx = await this.ctxWithDeps(task, all, head.commit)
      const taskInput = { key: task.key, kind: task.kind, params: task.params, requirementRefs: task.requirementRefs, allowedPaths: task.allowedPaths }
      const impl = await this.gw.call(this.scope(task, task.ownerAgent), 'implementer', { task: taskInput, round, attempt, scenario: b.scenario, previousFindings: findings }, ctx)
      const checked = validateChangeSet(impl.files, task.allowedPaths)
      if (checked.issues.length) {
        findings = checked.issues.map((i) => ({ severity: 'high' as const, path: i.path, line: null, message: `${i.rule}: ${i.message}`, requirementRef: null }))
        await this.emit({ type: 'changeset.rejected_by_policy', taskId: task.id, category: 'policy', payload: { round, issues: checked.issues.slice(0, 10) } })
        if (round === maxRounds) throw new TaskFailure(`The change set broke policy after ${round} rounds: ${checked.issues[0]!.message}`, 'policy')
        continue
      }
      // regenerating a task whose output is already in the repository (a delta build, a decision edit that did not touch it) changes nothing
      const headSnap = await snapshot(this.repoId, head.commit)
      if (checked.files.every((f) => (f.op === 'delete' ? !headSnap.has(f.path) : headSnap.get(f.path) === (f.content ?? '')))) {
        await fenced(this.L.buildId, this.L.epoch, async (tx) => {
          await tx.query(`UPDATE tasks SET status='done', finished_at=now(), round=$2 WHERE id=$1`, [task.id, round])
          await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'task.no_changes', taskId: task.id, agent: task.ownerAgent, payload: { key: task.key, attempt } })
        })
        return
      }
      const csId = await fenced(this.L.buildId, this.L.epoch, async (tx) => {
        const id = await storeChangeSet(tx, { repoId: this.repoId, buildId: this.L.buildId, taskId: task.id, baseCommit: head.commit, files: checked.files as FileWrite[], summary: impl.summary, round, author: `agent:${task.ownerAgent}`, dependenciesAdded: impl.dependenciesAdded })
        await tx.query(`UPDATE tasks SET round=$2, status='in_review' WHERE id=$1`, [task.id, round])
        await this.deps.crashAt?.('changeset.proposed', ++this.events)
        await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'changeset.proposed', taskId: task.id, agent: task.ownerAgent, payload: { changeSet: id, round, base: head.commit.slice(0, 12), files: checked.files.length } })
        return id
      })
      if (promptHashOf('reviewer', PROMPT_VERSIONS.reviewer) === promptHashOf('implementer', PROMPT_VERSIONS.implementer)) throw new TaskFailure('Reviewer and implementer share a prompt hash.', 'policy')
      const files = await loadChangeFiles(this.repoId, csId)
      const rev = await this.gw.call(this.scope(task, 'reviewer'), 'reviewer', { task: taskInput, changeSet: { id: csId, round, files: files.filter((f) => f.op !== 'delete').map((f) => ({ path: f.path, op: f.op, content: f.newContent ?? '' })) }, proposedPaths: checked.files.map((f) => f.path), scenario: b.scenario }, { ...ctx, files: {} })
      const hasBlocking = rev.findings.some((f) => f.severity === 'high' || f.severity === 'medium')
      const verdict = rev.verdict === 'approve' && hasBlocking ? 'request_changes' : rev.verdict
      await fenced(this.L.buildId, this.L.epoch, async (tx) => {
        await tx.query('INSERT INTO reviews (id, change_set_id, reviewer_agent, prompt_hash, round, verdict, findings) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)', [newId('rev'), csId, 'agent:reviewer', promptHashOf('reviewer', PROMPT_VERSIONS.reviewer), round, verdict, JSON.stringify(rev.findings)])
        await tx.query(`UPDATE change_sets SET status=$2 WHERE id=$1`, [csId, verdict === 'approve' ? 'approved' : verdict === 'reject' ? 'rejected' : 'rejected'])
        await this.deps.crashAt?.('review.completed', ++this.events)
        await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'review.completed', taskId: task.id, agent: 'reviewer', payload: { changeSet: csId, round, verdict, findings: rev.findings.length, blocking: rev.findings.filter((f) => f.severity === 'high' || f.severity === 'medium').length } })
      })
      if (verdict === 'approve') { await this.finishMerge(task, csId); return }
      if (verdict === 'reject') throw new TaskFailure('The reviewer rejected the change: ' + (rev.findings[0]?.message ?? ''), 'model')
      findings = rev.findings
      if (round === maxRounds) { await this.escalate(task, csId, rev.findings); throw new EscalatedError() }
    }
  }

  /** After three rounds of requested changes: stop and ask a person. */
  private async escalate(task: TaskRow, csId: string, findings: Finding[]) {
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`UPDATE change_sets SET status='in_review' WHERE id=$1`, [csId])
      await tx.query(`UPDATE tasks SET status='in_review', failure='escalated' WHERE id=$1`, [task.id])
      await tx.query(`UPDATE builds SET paused=true, result = COALESCE(result,'{}'::jsonb) || '{"pause_reason":"escalation"}'::jsonb WHERE id=$1`, [this.L.buildId])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'task.escalated', taskId: task.id, category: 'model', payload: { changeSet: csId, findings: findings.slice(0, 5).map((f) => f.message) } })
    })
    const slug = await this.projectSlug()
    const ws = (await q.one('SELECT slug FROM workspaces WHERE id=$1', [this.workspaceId]))!.slug
    await notifyWorkspace(this.workspaceId, 'notify_review', { kind: 'review_requested', title: `Review needed: ${task.title}`, body: 'The agents could not agree after three rounds.', link: `/app/${ws}/projects/${slug}/builds/${this.L.buildId}/changesets/${csId}` }, { roles: ['owner', 'admin', 'reviewer'] })
  }

  /** Serialised merge into main. Conflicts become a merge task. */
  private async finishMerge(task: TaskRow, csId: string): Promise<void> {
    const res = await this.merges.run(() => mergeChangeSet(this.repoId, csId, 'anvil:assembler'))
    if (res.ok) {
      await fenced(this.L.buildId, this.L.epoch, async (tx) => {
        await tx.query(`UPDATE tasks SET status='done', finished_at=now() WHERE id=$1`, [task.id])
        await tx.query('UPDATE builds SET head_commit=$2 WHERE id=$1', [this.L.buildId, res.commit])
        await this.deps.crashAt?.('changeset.merged', ++this.events)
        await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'changeset.merged', taskId: task.id, payload: { changeSet: csId, commit: res.commit.slice(0, 12), rebased: res.rebased } })
      })
      return
    }
    this.conflicts++
    await this.emit({ type: 'merge.conflict', taskId: task.id, payload: { changeSet: csId, paths: res.conflicts.map((c) => c.path) } })
    await this.resolveConflict(task, csId, res.conflicts)
  }

  private async resolveConflict(task: TaskRow, csId: string, conflicts: { path: string; merged?: string; ours: string | null; theirs: string | null }[]) {
    const b = await this.build()
    const mergeId = newId('tsk')
    const mergeKey = `merge:${task.key}`
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`INSERT INTO tasks (id, build_id, key, title, kind, owner_agent, status, acceptance, requirement_refs, allowed_paths, params, position, attempt)
        VALUES ($1,$2,$3,$4,'merge','merger','running',$5::jsonb,$6,$7,$8::jsonb,999,1) ON CONFLICT (build_id, key) DO UPDATE SET status='running', attempt=tasks.attempt+1`,
        [mergeId, this.L.buildId, mergeKey, `Resolve merge conflict from ${task.key}`, JSON.stringify(['Both sides of the conflict are preserved', 'The result builds']), task.requirementRefs, conflicts.map((c) => c.path), JSON.stringify({ originalTask: task.key, changeSet: csId })])
    })
    const mt = (await q.one('SELECT * FROM tasks WHERE build_id=$1 AND key=$2', [this.L.buildId, mergeKey]))!
    const mtask = toTask(mt)
    let currentConflicts = conflicts
    for (let attempt = 1; attempt <= 2; attempt++) {
      await this.assertRunning()
      const head = (await headOf(this.repoId))!
      const ctx = await this.ctxFor(mtask, head.commit, currentConflicts.map((c) => c.path))
      const out = await this.gw.call(this.scope(mtask, 'merger'), 'merger', { conflicts: currentConflicts, scenario: b.scenario }, ctx)
      const checked = validateChangeSet(out.files, currentConflicts.map((c) => c.path))
      if (checked.issues.length) throw new TaskFailure('The merge resolution broke policy: ' + checked.issues[0]!.message, 'policy')
      // the rest of the original change set (files that merged cleanly) rides along with the resolved files
      const conflictPaths = new Set(currentConflicts.map((c) => c.path))
      const carried: FileWrite[] = (await loadChangeFiles(this.repoId, csId)).filter((f) => !conflictPaths.has(f.path)).map((f) => ({ path: f.path, op: f.op, content: f.newContent ?? undefined }))
      checked.files = [...carried, ...checked.files]
      const mcs = await fenced(this.L.buildId, this.L.epoch, async (tx) => {
        const id = await storeChangeSet(tx, { repoId: this.repoId, buildId: this.L.buildId, taskId: mtask.id, baseCommit: head.commit, files: checked.files as FileWrite[], summary: `Resolve conflict for ${task.key}`, round: attempt, author: 'agent:merger' })
        await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'merge.resolution_proposed', taskId: mtask.id, agent: 'merger', payload: { changeSet: id, attempt } })
        return id
      })
      const files = await loadChangeFiles(this.repoId, mcs)
      const rev = await this.gw.call(this.scope(mtask, 'reviewer'), 'reviewer', { task: { key: mtask.key, kind: 'merge', requirementRefs: [], allowedPaths: mtask.allowedPaths }, changeSet: { id: mcs, round: attempt, files: files.filter((f) => f.op !== 'delete').map((f) => ({ path: f.path, op: f.op, content: f.newContent ?? '' })) }, scenario: b.scenario }, { ...ctx, files: {} })
      const ok = rev.verdict === 'approve' && !rev.findings.some((f) => f.severity === 'high' || f.severity === 'medium') && !files.some((f) => /^(<<<<<<<|=======|>>>>>>>)/m.test(f.newContent ?? ''))
      await fenced(this.L.buildId, this.L.epoch, async (tx) => {
        await tx.query('INSERT INTO reviews (id, change_set_id, reviewer_agent, prompt_hash, round, verdict, findings) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)', [newId('rev'), mcs, 'agent:reviewer', promptHashOf('reviewer', PROMPT_VERSIONS.reviewer), attempt, ok ? 'approve' : 'request_changes', JSON.stringify(rev.findings)])
        await tx.query(`UPDATE change_sets SET status=$2 WHERE id=$1`, [mcs, ok ? 'approved' : 'rejected'])
      })
      if (!ok) continue
      const res = await this.merges.run(() => mergeChangeSet(this.repoId, mcs, 'anvil:assembler'))
      if (res.ok) {
        await fenced(this.L.buildId, this.L.epoch, async (tx) => {
          await tx.query(`UPDATE tasks SET status='done', finished_at=now() WHERE id IN ($1,$2)`, [mtask.id, task.id])
          await tx.query('UPDATE builds SET head_commit=$2 WHERE id=$1', [this.L.buildId, res.commit])
          await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'merge.resolved', taskId: mtask.id, payload: { original: task.key, commit: res.commit.slice(0, 12), attempt } })
        })
        return
      }
      currentConflicts = res.conflicts
    }
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`UPDATE tasks SET status='failed', failure='merge conflict could not be resolved' WHERE id=$1`, [mtask.id])
    })
    throw new TaskFailure(`Merge conflict for ${task.key} could not be resolved after 2 attempts. A person needs to resolve it.`, 'tooling')
  }

  // ---- repair --------------------------------------------------------------------------------------------------------------------------

  private async runRepair(task: TaskRow, attempt: number) {
    const head = (await headOf(this.repoId))!
    const failures = (task.params.failures as { check: string; output: string }[]) ?? []
    const extra = (task.params.paths as string[]) ?? []
    const b = await this.build()
    const ctx = await this.ctxFor(task, head.commit, extra)
    const snap = await snapshot(this.repoId, head.commit)
    for (const [p, c] of snap) if (/^(src|app)\/.+\.(ts|py)$/.test(p) && c.length < 8000 && !(p in ctx.files)) ctx.files[p] = c
    const out = await this.gw.call(this.scope(task, 'repair'), 'repair', { failures, cycle: task.params.cycle, scenario: b.scenario }, ctx)
    const checked = validateChangeSet(out.files, task.allowedPaths)
    if (!out.files.length || checked.issues.length) {
      await this.emit({ type: 'repair.no_fix', taskId: task.id, agent: 'repair', category: out.category, payload: { diagnosis: out.diagnosis, issues: checked.issues.slice(0, 3) } })
      throw new TaskFailure(out.files.length ? 'The repair broke policy.' : `No fix found: ${out.diagnosis}`, out.category)
    }
    const csId = await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      const id = await storeChangeSet(tx, { repoId: this.repoId, buildId: this.L.buildId, taskId: task.id, baseCommit: head.commit, files: checked.files as FileWrite[], summary: `Repair: ${out.diagnosis}`.slice(0, 380), round: 1, author: 'agent:repair' })
      await tx.query(`UPDATE tasks SET status='in_review', round=1 WHERE id=$1`, [task.id])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'changeset.proposed', taskId: task.id, agent: 'repair', payload: { changeSet: id, round: 1, repair: true, diagnosis: out.diagnosis } })
      return id
    })
    void attempt
    const files = await loadChangeFiles(this.repoId, csId)
    const rev = await this.gw.call(this.scope(task, 'reviewer'), 'reviewer', { task: { key: task.key, kind: 'repair', requirementRefs: [], allowedPaths: task.allowedPaths }, changeSet: { id: csId, round: 1, files: files.filter((f) => f.op !== 'delete').map((f) => ({ path: f.path, op: f.op, content: f.newContent ?? '' })) }, scenario: b.scenario }, { ...ctx, files: {} })
    const blocking = rev.findings.some((f) => f.severity === 'high' || f.severity === 'medium')
    const verdict = rev.verdict === 'approve' && !blocking ? 'approve' : 'request_changes'
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query('INSERT INTO reviews (id, change_set_id, reviewer_agent, prompt_hash, round, verdict, findings) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)', [newId('rev'), csId, 'agent:reviewer', promptHashOf('reviewer', PROMPT_VERSIONS.reviewer), 1, verdict, JSON.stringify(rev.findings)])
      await tx.query(`UPDATE change_sets SET status=$2 WHERE id=$1`, [csId, verdict === 'approve' ? 'approved' : 'rejected'])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'review.completed', taskId: task.id, agent: 'reviewer', payload: { changeSet: csId, round: 1, verdict, findings: rev.findings.length, blocking: blocking ? 1 : 0 } })
    })
    if (verdict !== 'approve') throw new TaskFailure('The reviewer did not accept the repair: ' + (rev.findings[0]?.message ?? ''), 'model')
    await this.finishMerge(task, csId)
  }

  // ---- assembling and verifying ----------------------------------------------------------------------------------------------------------

  private async doAssembling() {
    const tasks = await this.tasks()
    const merged = await q.rows(`SELECT count(*)::int AS n FROM change_sets WHERE build_id=$1 AND status='merged'`, [this.L.buildId])
    const head = await headOf(this.repoId)
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`UPDATE builds SET status='verifying', head_commit=$2 WHERE id=$1`, [this.L.buildId, head?.commit ?? null])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'assembly.completed', payload: { commit: head?.commit.slice(0, 12), mergedChangeSets: merged[0]!.n, failedTasks: tasks.filter((t) => t.status === 'failed').map((t) => t.key), cancelledTasks: tasks.filter((t) => t.status === 'cancelled').map((t) => t.key) } })
    })
  }

  private async doVerifying(b: any) {
    const head = (await headOf(this.repoId))!
    const reqs = await q.rows('SELECT ref, kind, statement, acceptance FROM requirements WHERE set_id=$1 ORDER BY position', [this.setId])
    const smoke: { ref: string; text: string; check: SmokeCheck }[] = []
    for (const r of reqs) for (const c of (r.acceptance as { text: string; smoke?: SmokeCheck }[]) ?? []) if (c.smoke) smoke.push({ ref: r.ref, text: c.text, check: c.smoke })
    const files = await snapshot(this.repoId, head.commit)
    const runId = newId('sbx')
    const sbx = await this.deps.sandbox.create(runId)
    const set = activeSandboxes.get(this.L.buildId) ?? new Set<SandboxRun>()
    set.add(sbx); activeSandboxes.set(this.L.buildId, set)
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`INSERT INTO sandbox_runs (id, build_id, purpose, commit_hash, status, backend, resources) VALUES ($1,$2,'verify',$3,'running',$4,$5::jsonb)`, [runId, this.L.buildId, head.commit, this.deps.sandbox.id, JSON.stringify({ isolation: this.deps.sandbox.isolation, note: 'Dev sandbox: temp directory and scrubbed child processes, not a security boundary.' })])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'verify.started', payload: { commit: head.commit.slice(0, 12), sandbox: this.deps.sandbox.id, attempt: b.repair_cycles + 1 } })
    })
    const started = Date.now()
    const watcher = setInterval(() => { void q.one('SELECT status FROM builds WHERE id=$1', [this.L.buildId]).then((r) => { if (!r || isTerminal(r.status)) sbx.cancel() }).catch(() => {}) }, 400)
    const hbTimer = setInterval(() => { void this.hb().catch(() => sbx.cancel()) }, Math.max(1000, (this.deps.leaseMs ?? DEFAULT_LEASE_MS) / 3))
    let report
    try {
      report = await runVerification(sbx, {
        profile: b.stack_profile, files, smoke, timeouts: this.deps.verifyTimeouts, keepAlive: false,
        onCheck: async (c: CheckResult) => { await this.persistCheck(runId, c) },
      })
    } finally {
      clearInterval(watcher); clearInterval(hbTimer)
      set.delete(sbx)
      await sbx.destroy().catch(() => {})
    }
    const seconds = Math.ceil((Date.now() - started) / 1000)
    const cancelledNow = (await this.build()).status === 'cancelled'
    const inconclusive = report.checks.some((c) => c.status === 'inconclusive')
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`UPDATE sandbox_runs SET status=$2, finished_at=now(), exit_code=$3 WHERE id=$1 AND status='running'`, [runId, cancelledNow ? 'cancelled' : inconclusive ? 'inconclusive' : report.allPassed ? 'passed' : 'failed', report.allPassed ? 0 : 1])
      await tx.query('UPDATE builds SET sandbox_seconds = sandbox_seconds + $2 WHERE id=$1', [this.L.buildId, seconds])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'verify.finished', payload: { passed: report.allPassed, gate: report.gatePassed, checks: Object.fromEntries(report.checks.map((c) => [c.name, c.status])) } })
    })
    if (cancelledNow) return
    if (report.allPassed) { await this.finish('succeeded', { gate: true }); return }
    if (inconclusive) {
      const n = Number((await this.build()).result?.inconclusive ?? 0)
      if (n < 2) { await fenced(this.L.buildId, this.L.epoch, async (tx) => { await tx.query(`UPDATE builds SET result = COALESCE(result,'{}'::jsonb) || jsonb_build_object('inconclusive', $2::int) WHERE id=$1`, [this.L.buildId, n + 1]) }); return }
      await this.finish('partial', { reason: 'verification_inconclusive', category: 'infrastructure' })
      return
    }
    await this.planRepair(b, report.checks, files)
  }

  private async persistCheck(runId: string, c: CheckResult) {
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      const id = newId('chk')
      await tx.query('INSERT INTO verification_checks (id, sandbox_run_id, build_id, name, status, duration_ms, output, summary) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)', [id, runId, this.L.buildId, c.name, c.status, c.durationMs, c.output, JSON.stringify(c.summary)])
      for (const t of c.tests) await tx.query('INSERT INTO test_results (id, check_id, name, status, message, requirement_ref) VALUES ($1,$2,$3,$4,$5,$6)', [newId('tst'), id, t.name.slice(0, 300), t.status, t.message, t.requirementRef])
      await this.deps.crashAt?.('check.completed', ++this.events)
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'check.completed', payload: { check: c.name, status: c.status, durationMs: c.durationMs, tests: c.tests.length } })
    })
  }

  /** Map failures to responsible files and tasks, then create a bounded repair task; stop when the failure repeats. */
  private async planRepair(b: any, checks: CheckResult[], files: Map<string, string>) {
    const failed = checks.filter((c) => c.status === 'failed')
    const failureHash = hash(failed.map((c) => c.name + ':' + c.output.replace(/\d+(\.\d+)?\s?ms|port \d+|anvil-(sbx|app)-\w+/g, '#').slice(0, 600)).join('|'))
    const prev = b.result?.lastFailureHash
    const cycles = b.repair_cycles
    if (cycles >= this.budgets.max_repair_cycles) { await this.finish('partial', { reason: 'repair_cycles_exhausted', failures: failed.map((c) => c.name), category: 'model' }); return }
    if (prev === failureHash) { await this.finish('partial', { reason: 'repair_not_converging', failures: failed.map((c) => c.name), category: 'model' }); return }
    const mentioned = new Set<string>()
    for (const c of failed) for (const m of c.output.matchAll(/([\w./-]+\.(?:ts|py|js|json))/g)) { const p = m[1]!.replace(/^dist\//, '').replace(/\.js$/, '.ts'); for (const cand of [m[1]!, p, p.replace(/^\.\//, '')]) if (files.has(cand)) mentioned.add(cand) }
    const owners = mentioned.size ? await q.rows(`SELECT DISTINCT t.key FROM change_set_files f JOIN change_sets cs ON cs.id=f.change_set_id JOIN tasks t ON t.id=cs.task_id WHERE cs.build_id=$1 AND cs.status='merged' AND f.path = ANY($2)`, [this.L.buildId, [...mentioned]]) : []
    const key = `repair-${cycles + 1}`
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(
        `INSERT INTO tasks (id, build_id, key, title, kind, owner_agent, status, acceptance, requirement_refs, allowed_paths, params, position)
         VALUES ($1,$2,$3,$4,'repair','repair','ready',$5::jsonb,'{}',$6,$7::jsonb,$8)`,
        [newId('tsk'), this.L.buildId, key, `Repair: ${failed.map((c) => c.name).join(', ')} failed`, JSON.stringify(['The failing checks pass on the next verification']), ['src/**', 'app/**', 'test/**', 'tests/**', 'public/**', 'package.json', 'tsconfig.json', 'requirements.txt'], JSON.stringify({ cycle: cycles + 1, failures: failed.map((c) => ({ check: c.name, output: c.output.slice(0, 4000) })), paths: [...mentioned], responsibleTasks: owners.map((o) => o.key) }), 1000 + cycles],
      )
      await tx.query(`UPDATE builds SET status='repairing', repair_cycles=repair_cycles+1, result = COALESCE(result,'{}'::jsonb) || jsonb_build_object('lastFailureHash', $2::text) WHERE id=$1`, [this.L.buildId, failureHash])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'repair.created', category: failed.some((c) => c.name === 'boot') ? 'model' : 'model', payload: { task: key, cycle: cycles + 1, failures: failed.map((c) => c.name), files: [...mentioned], responsibleTasks: owners.map((o) => o.key) } })
    })
    await notifyWorkspace(this.workspaceId, 'notify_verify', { kind: 'verification_failed', title: `Verification failed (${failed.map((c) => c.name).join(', ')})`, body: 'A repair task was created.', link: `/app/${(await q.one('SELECT slug FROM workspaces WHERE id=$1', [this.workspaceId]))!.slug}/projects/${await this.projectSlug()}/builds/${this.L.buildId}/verification` }, { roles: ['owner', 'admin', 'builder'] })
  }

  // ---- finish ---------------------------------------------------------------------------------------------------------------------------------

  private async finish(status: 'succeeded' | 'partial' | 'failed' | 'budget_exceeded', detail: Record<string, unknown>) {
    const head = await headOf(this.repoId)
    const report = await buildReport(this.L.buildId).catch(() => null)
    const b = await this.build()
    await fenced(this.L.buildId, this.L.epoch, async (tx) => {
      await tx.query(`UPDATE tasks SET status='cancelled' WHERE build_id=$1 AND status IN ('blocked','ready','running')`, [this.L.buildId])
      await tx.query(`UPDATE builds SET status=$2, finished_at=now(), head_commit=$3, paused=false, result = COALESCE(result,'{}'::jsonb) || $4::jsonb WHERE id=$1`, [this.L.buildId, status, head?.commit ?? null, JSON.stringify({ ...detail, report })])
      const period = new Date().toISOString().slice(0, 7)
      await tx.query(`INSERT INTO usage_counters (workspace_id, period, tokens, sandbox_seconds) VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id, period) DO UPDATE SET tokens = usage_counters.tokens + $3, sandbox_seconds = usage_counters.sandbox_seconds + $4`, [this.workspaceId, period, Number(b.spent_tokens), b.sandbox_seconds])
      await appendEvent(tx, this.L.buildId, this.L.epoch, { type: 'build.finished', category: (detail.category as FailureCategory | undefined) ?? null, payload: { status, ...detail, commit: head?.commit.slice(0, 12) } })
    })
    const slug = (await q.one('SELECT slug FROM workspaces WHERE id=$1', [this.workspaceId]))!.slug
    await notifyWorkspace(this.workspaceId, 'notify_build', { kind: 'build_finished', title: `Build #${b.number} ${status.replace('_', ' ')}`, body: status === 'succeeded' ? 'Verification passed. Open the preview or export the code.' : 'Open the build to see what happened.', link: `/app/${slug}/projects/${await this.projectSlug()}/builds/${this.L.buildId}` })
    await audit({ workspaceId: this.workspaceId, actor: { id: null, label: 'Anvil orchestrator' }, action: `build.${status}`, target: this.L.buildId })
  }
}

export { ProviderError }
