import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { q } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { MockProvider, type MockFaults } from '@/core/agents/mock'
import type { AgentRequest, AgentResponse } from '@/core/agents/protocol'
import { setRuntime } from '@/core/runtime'
import { runBuild } from '@/core/orchestrator/runner'
import { LocalSandboxProvider } from '@/core/sandbox/local'
import { snapshot } from '@/core/repo/store'
import { getBuild, issueCommand, removeTask, editTask, startBuild, listTasks } from '@/modules/builds'
import { approveRequirements, editRequirements, generateRequirements, getSet, listRequirements } from '@/modules/projects'
import { reviewQueue } from '@/modules/reviews'
import { addMember, eventTypes, makeApprovedProject, makeTenant, resetDb, waitBuild, type Fixture } from '../helpers/fixtures'

/** A mock model with scripted behaviour for the pipeline tests: slow implementers, or a reviewer that never agrees on one task. */
class Scripted extends MockProvider {
  constructor(private o: { delayImplementer?: number; blockReviewFor?: string } = {}, faults: MockFaults = {}) { super(faults) }
  async complete(req: AgentRequest): Promise<AgentResponse> {
    if (req.role === 'implementer' && this.o.delayImplementer) await new Promise((r) => setTimeout(r, this.o.delayImplementer))
    const res = await super.complete(req)
    if (req.role === 'reviewer' && this.o.blockReviewFor && (req.input.task as { key: string }).key === this.o.blockReviewFor) {
      res.output = { verdict: 'request_changes', findings: [{ severity: 'medium', path: null, line: null, message: 'I am not convinced. Rework the whole module.', requirementRef: null }] }
    }
    return res
  }
}
const use = (p: MockProvider) => setRuntime({ provider: p })
afterEach(() => use(new MockProvider()))
beforeEach(async () => { await resetDb(); use(new MockProvider()) })

const repoOf = async (projectId: string) => (await q.one('SELECT repo_id FROM projects WHERE id=$1', [projectId])).repo_id as string
const headFiles = async (buildId: string) => { const b = await q.one('SELECT head_commit, project_id FROM builds WHERE id=$1', [buildId]); return snapshot(await repoOf(b.project_id), b.head_commit) }
const events = (buildId: string) => q.rows('SELECT seq, type, task_id, category, payload FROM build_events WHERE build_id=$1 ORDER BY seq', [buildId])
const taskKeys = async (buildId: string) => new Map((await q.rows('SELECT id, key FROM tasks WHERE build_id=$1', [buildId])).map((t) => [t.id as string, t.key as string]))
const waitFor = async (pred: () => Promise<boolean>, ms = 60_000) => { const t0 = Date.now(); while (!(await pred())) { if (Date.now() - t0 > ms) throw new Error('condition not met'); await new Promise((r) => setTimeout(r, 100)) } }
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as DomainError | null

async function startClean(f: Fixture, project: Parameters<typeof startBuild>[2], extra: Parameters<typeof startBuild>[3] = {}) {
  return startBuild(f.tenant, f.user, project, { scenario: 'clean', requirePlanApproval: false, ...extra })
}

describe('a clean build', () => {
  it('goes from spec to a verified app, honouring dependencies, parallelism, reviewer isolation and traceability', async () => {
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    const id = await startClean(f, project)
    expect((await waitBuild(id)).status).toBe('succeeded')
    const ev = await events(id), names = await taskKeys(id)

    // stages happen in order
    const order = ev.map((e) => e.type)
    for (const [a, b] of [['plan.proposed', 'plan.approved'], ['plan.approved', 'build.started'], ['build.started', 'scaffold.committed'], ['scaffold.committed', 'tasks.finished'], ['tasks.finished', 'assembly.completed'], ['assembly.completed', 'verify.started'], ['verify.started', 'build.finished']] as const) expect(order.indexOf(a)).toBeLessThan(order.indexOf(b))

    // a task only starts after every task it depends on has merged
    const tasks = await q.rows('SELECT id, key, blocked_by FROM tasks WHERE build_id=$1', [id])
    const mergedAt = new Map(ev.filter((e) => e.type === 'changeset.merged').map((e) => [names.get(e.task_id), e.seq as number]))
    const startedAt = new Map(ev.filter((e) => e.type === 'task.started').map((e) => [names.get(e.task_id), e.seq as number]))
    expect(tasks.length).toBeGreaterThanOrEqual(8)
    for (const t of tasks) for (const dep of t.blocked_by as string[]) expect(startedAt.get(t.key)!).toBeGreaterThan(mergedAt.get(names.get(dep))!)

    // independent tasks overlap, and never more than the plan allows
    expect(startedAt.get('entity-invoice')!).toBeLessThan(mergedAt.get('entity-client')!)
    let running = 0, peak = 0
    for (const e of ev) { if (e.type === 'task.started') peak = Math.max(peak, ++running); if (e.type === 'changeset.merged') running-- }
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(3)

    // the reviewer is never the implementer's prompt
    const calls = await q.rows(`SELECT agent_ref, prompt_hash FROM llm_calls WHERE build_id=$1`, [id])
    const impl = new Set(calls.filter((c) => c.agent_ref.startsWith('implementer')).map((c) => c.prompt_hash)), rev = new Set(calls.filter((c) => c.agent_ref === 'reviewer').map((c) => c.prompt_hash))
    expect(impl.size).toBe(1); expect(rev.size).toBe(1)
    expect([...impl][0]).not.toBe([...rev][0])
    expect((await q.rows(`SELECT DISTINCT prompt_hash FROM reviews r JOIN change_sets c ON c.id=r.change_set_id WHERE c.build_id=$1`, [id])).map((r) => r.prompt_hash)).toEqual([[...rev][0]])

    // every generated source file is labelled, and cost adds up
    const files = await headFiles(id)
    for (const [p, c] of files) if (/^(src|test)\/.+\.ts$/.test(p)) expect(c.split('\n')[0]).toContain('Machine-generated by Anvil')
    expect(files.get('MACHINE_GENERATED.md')).toContain('Machine-generated')
    const b = await q.one('SELECT spent_tokens, spent_cost_micros FROM builds WHERE id=$1', [id])
    const sums = await q.one('SELECT sum(tokens_in+tokens_out)::bigint AS t, sum(cost_micros)::bigint AS c FROM llm_calls WHERE build_id=$1', [id])
    expect(Number(b.spent_tokens)).toBe(Number(sums.t)); expect(Number(b.spent_cost_micros)).toBe(Number(sums.c))

    // traceability: requirement -> task -> file -> test
    const report = (await q.one('SELECT result FROM builds WHERE id=$1', [id])).result.report
    expect(report.requirements.filter((r: any) => r.kind === 'story').every((r: any) => r.status === 'verified')).toBe(true)
    expect(report.coverage.verified).toBeGreaterThanOrEqual(report.requirements.filter((r: any) => r.kind === 'story').length)
    expect(report.requirements.find((r: any) => /^Amounts/.test(r.statement)).status).toBe('implemented') // a constraint with no automated check is reported as such, not as verified
    const r1 = report.requirements.find((r: any) => r.ref === 'R-1')
    expect(r1.tasks.map((t: any) => t.key)).toContain('entity-client')
    expect(r1.files).toContain('src/routes/client.ts')
    expect(r1.tests.some((t: any) => t.status === 'passed')).toBe(true)
    expect(report.checks.map((c: any) => c.name)).toEqual(['install', 'typecheck', 'lint', 'sast', 'build', 'test', 'boot', 'smoke'])
  })

  it('python profile builds and verifies too', async () => {
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f, undefined, { stack: 'fastapi' })
    const id = await startClean(f, project)
    expect((await waitBuild(id)).status).toBe('succeeded')
    const files = await headFiles(id)
    expect(files.has('app/routes/client.py')).toBe(true)
    expect(files.has('src/server.ts')).toBe(false)
    expect((await q.rows(`SELECT 1 FROM test_results t JOIN verification_checks c ON c.id=t.check_id WHERE c.build_id=$1 AND t.requirement_ref='R-1' AND t.status='passed'`, [id])).length).toBeGreaterThan(0)
  })
})

describe('review, merge and repair loops', () => {
  it('realistic scenario: a revision round, a merge conflict, and a boot failure repaired', async () => {
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    const id = await startBuild(f.tenant, f.user, project, { scenario: 'realistic', requirePlanApproval: false })
    expect((await waitBuild(id)).status).toBe('succeeded')
    const ev = await events(id), names = await taskKeys(id)
    // the debug line was caught in round 1 and gone in round 2
    const t = await q.one(`SELECT id FROM tasks WHERE build_id=$1 AND key='entity-client'`, [id])
    const revs = await q.rows(`SELECT r.verdict, r.round, r.findings FROM reviews r JOIN change_sets c ON c.id=r.change_set_id WHERE c.task_id=$1 ORDER BY r.created_at`, [t.id])
    expect(revs.map((r) => r.verdict)).toEqual(['request_changes', 'approve'])
    expect(revs[0]!.findings[0]).toMatchObject({ severity: 'medium', path: 'src/routes/client.ts', line: 7 })
    // conflict on the shared registry, resolved by a reviewed merge task
    expect(ev.some((e) => e.type === 'merge.conflict')).toBe(true)
    const merge = (await q.one(`SELECT id, status FROM tasks WHERE build_id=$1 AND kind='merge'`, [id]))
    expect(merge.status).toBe('done')
    expect((await q.rows(`SELECT verdict FROM reviews r JOIN change_sets c ON c.id=r.change_set_id WHERE c.task_id=$1`, [merge.id])).map((r) => r.verdict)).toEqual(['approve'])
    const index = (await headFiles(id)).get('src/routes/index.ts')!
    expect(index).toContain('registerClients(r)'); expect(index).toContain('registerInvoices(r)'); expect(index).not.toContain('<<<<<<<')
    // boot failed on a missing env var, a repair task fixed config.ts, and the second verification passed
    const failedBoot = await q.one(`SELECT output FROM verification_checks WHERE build_id=$1 AND name='boot' AND status='failed'`, [id])
    expect(failedBoot.output).toContain('Missing required environment variable DATA_FILE')
    const rep = ev.find((e) => e.type === 'repair.created')!
    expect(rep.payload.failures).toContain('boot')
    expect((await q.one(`SELECT status, repair_cycles FROM builds b WHERE b.id=$1`, [id]))).toMatchObject({ status: 'succeeded', repair_cycles: 1 })
    expect((await headFiles(id)).get('src/config.ts')).toContain("env.DATA_FILE ?? 'data/db.json'")
    void names
  })

  it('an unfixable defect ends partial, with a repair attempt, evidence and a categorised cause', async () => {
    use(new MockProvider({ unfixable: true }))
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    const id = await startClean(f, project)
    expect((await waitBuild(id)).status).toBe('partial')
    const b = await getBuild(f.tenant, id)
    expect(['repair_not_converging', 'repair_cycles_exhausted']).toContain(b.result.reason)
    expect((await eventTypes(id))).toContain('repair.no_fix')
    expect((await q.one(`SELECT output FROM verification_checks WHERE build_id=$1 AND name='typecheck' AND status='failed' LIMIT 1`, [id])).output).toContain('src/store.ts')
    expect(b.result.category).toBe('model')
    expect((await q.one(`SELECT count(*)::int AS n FROM build_events WHERE build_id=$1 AND category='model'`, [id])).n).toBeGreaterThan(0)
  })

  it('after three rounds of requested changes the change set goes to a person; only a reviewer decides; approval resumes the build', async () => {
    use(new Scripted({ blockReviewFor: 'entity-client' }))
    const f = await makeTenant('pro')
    const reviewer = await addMember(f, 'reviewer'), builder = await addMember(f, 'builder')
    const { project } = await makeApprovedProject(f)
    const id = await startClean(f, project)
    await waitBuild(id, (b) => b.paused)
    expect((await getBuild(f.tenant, id)).result.pause_reason).toBe('escalation')
    expect((await eventTypes(id))).toContain('task.escalated')
    const queue = await reviewQueue(f.workspaceId)
    expect(queue.changeSets).toHaveLength(1)
    const cs = queue.changeSets[0]!
    // a builder cannot approve; a reviewer can
    expect((await err(issueCommand(builder.tenant, builder.user, id, 'human_decision', { changeSetId: cs.id, decision: 'approve' })))?.code).toBe('FORBIDDEN')
    expect((await err(issueCommand(reviewer.tenant, reviewer.user, id, 'human_decision', { changeSetId: cs.id, decision: 'maybe' })))?.extra.field).toBe('decision')
    await issueCommand(reviewer.tenant, reviewer.user, id, 'human_decision', { changeSetId: cs.id, decision: 'approve', comment: 'Fine by me' })
    expect((await waitBuild(id)).status).toBe('succeeded')
    expect((await q.one(`SELECT human_decision, decided_by, status FROM change_sets WHERE id=$1`, [cs.id]))).toMatchObject({ human_decision: 'approve', decided_by: reviewer.user.id, status: 'merged' })
    expect((await q.one(`SELECT reviewer_agent FROM reviews WHERE change_set_id=$1 AND verdict='approve'`, [cs.id])).reviewer_agent).toBe(`human:${reviewer.user.id}`)
    expect((await reviewQueue(f.workspaceId)).changeSets).toHaveLength(0)
    // deciding twice is a conflict
    expect((await err(issueCommand(reviewer.tenant, reviewer.user, id, 'human_decision', { changeSetId: cs.id, decision: 'approve' })))?.code).toBe('INVALID_STATE')
  })

  it('a human rejection fails the task and cancels what depends on it; the build ends partial', async () => {
    use(new Scripted({ blockReviewFor: 'entity-client' }))
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    const id = await startClean(f, project, { budgets: { max_repair_cycles: 1 } })
    await waitBuild(id, (b) => b.paused)
    const cs = (await reviewQueue(f.workspaceId)).changeSets[0]!
    await issueCommand(f.tenant, f.user, id, 'human_decision', { changeSetId: cs.id, decision: 'reject', comment: 'No.' })
    expect((await waitBuild(id)).status).toBe('partial')
    const st = Object.fromEntries((await listTasks(id)).map((t: any) => [t.key, t.status]))
    expect(st['entity-client']).toBe('failed')
    for (const k of ['csv', 'wire', 'frontend', 'acceptance']) expect(st[k]).toBe('cancelled')
    expect(st['entity-invoice']).toBe('done')
  })
})

describe('controlling a running build', () => {
  it('cancel stops the build, kills the sandbox, expires nothing it should not, and later commands are refused', async () => {
    use(new Scripted({ delayImplementer: 400 }))
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    const id = await startClean(f, project)
    await waitFor(async () => (await eventTypes(id)).includes('task.started'))
    await issueCommand(f.tenant, f.user, id, 'cancel')
    expect((await waitBuild(id)).status).toBe('cancelled')
    const b = await getBuild(f.tenant, id)
    expect(b.cancelReason).toBe('user')
    expect((await q.rows(`SELECT status FROM tasks WHERE build_id=$1 AND status IN ('running','ready','blocked','in_review')`, [id])).length).toBe(0)
    expect((await q.rows(`SELECT 1 FROM sandbox_runs WHERE build_id=$1 AND status IN ('running','starting')`, [id])).length).toBe(0)
    expect((await q.rows(`SELECT 1 FROM build_commands WHERE build_id=$1 AND consumed_at IS NULL`, [id])).length).toBe(0)
    expect((await err(issueCommand(f.tenant, f.user, id, 'pause')))?.extra.code).toBe('build_finished')
  })

  it('pause holds new tasks; changing a decision while paused regenerates the tasks that depend on it', async () => {
    use(new Scripted({ delayImplementer: 250 }))
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    const id = await startClean(f, project)
    await waitFor(async () => (await eventTypes(id)).includes('changeset.merged'))
    await issueCommand(f.tenant, f.user, id, 'pause')
    await waitFor(async () => (await q.one('SELECT paused FROM builds WHERE id=$1', [id])).paused === true && !(await q.rows(`SELECT 1 FROM tasks WHERE build_id=$1 AND status='running'`, [id])).length)
    const started = (await eventTypes(id)).filter((t) => t === 'task.started').length
    await new Promise((r) => setTimeout(r, 900))
    expect((await eventTypes(id)).filter((t) => t === 'task.started').length).toBe(started) // nothing new starts while paused
    expect((await err(issueCommand(f.tenant, f.user, id, 'edit_decision', { key: 'orm', value: 'prisma' })))?.extra.field).toBe('key')
    expect((await err(issueCommand(f.tenant, f.user, id, 'edit_decision', { key: 'storage', value: 'mongo' })))?.extra.field).toBe('value')
    await issueCommand(f.tenant, f.user, id, 'edit_decision', { key: 'storage', value: 'memory' })
    await new Promise((r) => setTimeout(r, 400))
    await issueCommand(f.tenant, f.user, id, 'resume')
    expect((await waitBuild(id)).status).toBe('succeeded')
    const ev = (await events(id)).find((e) => e.type === 'decision.edited')!
    expect(ev.payload).toMatchObject({ key: 'storage', value: 'memory' })
    expect(ev.payload.regenerate).toContain('data')
    const files = await headFiles(id)
    expect(files.get('src/config.ts')).toContain('dataFile: null')
    expect(files.get('docs/ARCHITECTURE.md')).toContain('**storage**: memory')
    const decisions = await q.rows(`SELECT value, status FROM architecture_decisions WHERE key='storage' AND build_id=$1 ORDER BY created_at`, [id])
    expect(decisions.map((d) => `${d.value}:${d.status}`)).toEqual(['file:superseded', 'memory:active'])
  })

  it('the plan waits for approval, can be edited, and only builders approve it, once', async () => {
    const f = await makeTenant('pro')
    const viewer = await addMember(f, 'viewer'), builder = await addMember(f, 'builder')
    const { project } = await makeApprovedProject(f)
    const id = await startBuild(f.tenant, f.user, project, { scenario: 'clean', requirePlanApproval: true })
    await waitBuild(id, (b) => b.plan_state === 'awaiting_approval')
    await new Promise((r) => setTimeout(r, 700))
    expect((await q.one('SELECT status FROM builds WHERE id=$1', [id])).status).toBe('planning')
    expect((await q.rows('SELECT 1 FROM change_sets WHERE build_id=$1', [id])).length).toBe(0) // nothing is generated before approval
    expect((await err(issueCommand(viewer.tenant, viewer.user, id, 'approve_plan')))?.code).toBe('FORBIDDEN')
    expect((await err(removeTask(f.tenant, f.user, id, 'data')))?.extra.code).toBe('has_dependents')
    expect((await removeTask(f.tenant, f.user, id, 'frontend', true)).removed).toBe(2) // frontend and the acceptance task that waits for it
    await editTask(f.tenant, f.user, id, 'csv', { title: 'CSV export (formula safe)', acceptance: ['Header row first'] })
    expect((await err(editTask(f.tenant, f.user, id, 'csv', { title: 'x' })))?.extra.field).toBe('title')
    await issueCommand(builder.tenant, builder.user, id, 'approve_plan')
    expect((await waitBuild(id)).status).toBe('succeeded')
    expect((await err(issueCommand(builder.tenant, builder.user, id, 'approve_plan')))?.code).toBe('INVALID_STATE')
    expect((await err(removeTask(f.tenant, f.user, id, 'csv')))?.extra.code).toBe('not_awaiting_plan')
    const files = await headFiles(id)
    expect(files.has('public/app.js')).toBe(false)
    expect(files.has('src/csv.ts')).toBe(true)
    expect((await q.one(`SELECT title FROM tasks WHERE build_id=$1 AND key='csv'`, [id])).title).toBe('CSV export (formula safe)')
  })

  it('rejecting the plan cancels the build before any code exists', async () => {
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    const id = await startBuild(f.tenant, f.user, project, { scenario: 'clean', requirePlanApproval: true })
    await waitBuild(id, (b) => b.plan_state === 'awaiting_approval')
    await issueCommand(f.tenant, f.user, id, 'reject_plan')
    expect((await waitBuild(id)).status).toBe('cancelled')
    expect((await getBuild(f.tenant, id)).cancelReason).toBe('plan_rejected')
  })

  it('a build that runs out of budget stops and keeps what it has', async () => {
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    const id = await startClean(f, project, { budgets: { max_tokens: 9000 } })
    expect((await waitBuild(id)).status).toBe('budget_exceeded')
    const b = await getBuild(f.tenant, id)
    expect(b.result.reason).toBe('tokens')
    expect(b.headCommit).not.toBeNull()
    expect(b.spentTokens).toBeLessThanOrEqual(9000)
  })
})

describe('recovery', () => {
  it('a build killed at any event boundary is taken over and finishes with the same repository', async () => {
    const f = await makeTenant('pro')
    const reference = await (async () => {
      const { project } = await makeApprovedProject(f)
      const id = await startClean(f, project)
      expect((await waitBuild(id)).status).toBe('succeeded')
      return [...(await headFiles(id)).entries()].sort()
    })()
    for (const crashAfter of [4, 11, 19, 30]) {
      const { project } = await makeApprovedProject(f)
      const id = await startClean(f, project, { autoRun: false })
      const deps = { provider: new MockProvider(), sandbox: new LocalSandboxProvider(), owner: `orch-doomed-${crashAfter}`, pollMs: 20 }
      let n = 0
      const crash = () => { const e = new Error('process died'); e.name = 'SimulatedCrash'; return e }
      await expect(runBuild(id, { ...deps, crashAt: () => { if (++n === crashAfter) throw crash() } })).rejects.toMatchObject({ name: 'SimulatedCrash' })
      expect((await q.one('SELECT status FROM builds WHERE id=$1', [id])).status).not.toBe('succeeded')
      // another orchestrator takes over (the dead one's lease is forced; its epoch is now stale)
      const outcome = await runBuild(id, { ...deps, owner: 'orch-rescue', force: true })
      expect(outcome).toBe('finished')
      expect((await q.one('SELECT status FROM builds WHERE id=$1', [id])).status).toBe('succeeded')
      expect([...(await headFiles(id)).entries()].sort()).toEqual(reference)
      // no change set merged twice, no task done twice
      expect((await q.rows(`SELECT task_id FROM change_sets WHERE build_id=$1 AND status='merged' GROUP BY task_id HAVING count(*)>1`, [id])).length).toBe(0)
      const epochs = (await events(id)).filter((e) => e.type === 'lease.acquired').map((e) => e.payload.epoch)
      expect(epochs).toEqual([1, 2])
    }
  })
})

describe('changing requirements', () => {
  it('a delta build reruns only the tasks that trace to the edited requirement', async () => {
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    const a = await startClean(f, project)
    expect((await waitBuild(a)).status).toBe('succeeded')
    const v1 = await getSet(project.id, 1)
    const cur = (await listRequirements(v1.id)).find((r) => /^Amounts are shown in/.test(r.statement))!
    const draft = await editRequirements(f.tenant, f.user, project, 1, [{ ref: cur.ref, statement: 'Amounts are shown in EUR.' }])
    expect(draft.version).toBe(2)
    expect((await getSet(project.id, 1)).status).toBe('approved') // the old version stays in force until the new one is approved
    expect((await err(editRequirements(f.tenant, f.user, project, 1, [{ ref: cur.ref, statement: 'Stale edit.' }])))?.code).toBe('VERSION_CONFLICT')
    await approveRequirements(f.tenant, f.user, project, 2)
    expect((await getSet(project.id, 1)).status).toBe('superseded')
    const b = await startClean(f, project, { delta: true })
    expect((await waitBuild(b)).status).toBe('succeeded')
    const plan = (await events(b)).find((e) => e.type === 'plan.proposed')!
    expect([...plan.payload.delta.impacted].sort()).toEqual(['acceptance', 'architecture', 'frontend'])
    expect(plan.payload.delta.carried).toEqual(expect.arrayContaining(['data', 'auth', 'entity-client', 'entity-invoice']))
    expect(plan.payload.delta.impacted).toContain('frontend')
    const ran = (await q.rows(`SELECT DISTINCT t.key FROM change_sets c JOIN tasks t ON t.id=c.task_id WHERE c.build_id=$1`, [b])).map((r) => r.key as string)
    const names = await taskKeys(b)
    const unchanged = (await events(b)).filter((e) => e.type === 'task.no_changes').map((e) => names.get(e.task_id)!)
    expect(unchanged).toEqual(['acceptance']) // regenerated, identical output: nothing to review or merge
    expect([...ran, ...unchanged].sort()).toEqual([...plan.payload.delta.impacted].sort())
    expect((await q.rows(`SELECT 1 FROM tasks WHERE build_id=$1 AND carried`, [b])).length).toBe(plan.payload.delta.carried.length)
    expect((await headFiles(b)).get('public/app.js')).toContain("CURRENCY = 'EUR'")
  })
})

describe('gates around starting a build', () => {
  it('enforces roles, verification, approved requirements, a single active build, and plan quotas', async () => {
    const f = await makeTenant('free')
    const viewer = await addMember(f, 'viewer'), reviewer = await addMember(f, 'reviewer')
    const { project } = await makeApprovedProject(f)
    expect((await err(startBuild(viewer.tenant, viewer.user, project)))?.code).toBe('FORBIDDEN')
    expect((await err(startBuild(reviewer.tenant, reviewer.user, project)))?.code).toBe('FORBIDDEN')
    // unapproved requirements
    const fresh = await makeApprovedProject(f)
    await q.exec(`UPDATE requirement_sets SET status='draft' WHERE project_id=$1`, [fresh.project.id])
    expect((await err(startBuild(f.tenant, f.user, fresh.project)))?.extra.code).toBe('requirements_unapproved')
    // unverified email
    await q.exec('UPDATE users SET email_verified_at=NULL WHERE id=$1', [f.user.id])
    expect((await err(startBuild(f.tenant, { ...f.user, emailVerified: false }, project)))?.code).toBe('EMAIL_NOT_VERIFIED')
    await q.exec('UPDATE users SET email_verified_at=now() WHERE id=$1', [f.user.id])
    // one active build at a time
    use(new Scripted({ delayImplementer: 300 }))
    const id = await startBuild(f.tenant, f.user, project, { scenario: 'clean', requirePlanApproval: true })
    expect((await err(startBuild(f.tenant, f.user, project)))?.extra.code).toBe('build_active')
    // another workspace sees the build as not found
    const other = await makeTenant('pro')
    expect((await err(getBuild(other.tenant, id)))?.code).toBe('NOT_FOUND')
    expect((await err(issueCommand(other.tenant, other.user, id, 'cancel')))?.code).toBe('NOT_FOUND')
    await issueCommand(f.tenant, f.user, id, 'cancel')
    await waitBuild(id)
    // quota: the Free plan allows five builds a month
    await q.exec(`INSERT INTO usage_counters (workspace_id, period, builds) VALUES ($1,$2,5) ON CONFLICT (workspace_id, period) DO UPDATE SET builds=5`, [f.workspaceId, new Date().toISOString().slice(0, 7)])
    const limit = await err(startBuild(f.tenant, f.user, project))
    expect(limit).toMatchObject({ code: 'LIMIT_EXCEEDED', extra: { code: 'plan_limit', limit: 'builds' } })
    expect(limit!.status).toBe(402)
  })

  it('an invalid requirement edit and an empty spec are refused with field errors', async () => {
    const f = await makeTenant('pro')
    const { project } = await makeApprovedProject(f)
    expect((await err(editRequirements(f.tenant, f.user, project, 1, [{ ref: 'R-1', statement: 'no' }])))?.extra.field).toBe('statement')
    expect((await err(editRequirements(f.tenant, f.user, project, 1, [{ ref: 'R-99', statement: 'A perfectly fine statement here.' }])))?.code).toBe('NOT_FOUND')
    expect((await err(generateRequirements(f.tenant, f.user, project)))).toBeNull() // draft v2 from the same spec is allowed
    void getSet
  })
})
