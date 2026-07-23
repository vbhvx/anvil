import { q } from '@/lib/db'
import { newId } from '@/lib/ids'
import { _resetRateLimits } from '@/lib/rate-limit'
import type { PlanKey } from '@/lib/plans'
import { getUserById, type User } from '@/modules/identity'
import { createWorkspace, resolveTenant, type Tenant } from '@/modules/workspaces'
import { answerQuestions, approveRequirements, createProject, generateRequirements, listQuestions, type Project } from '@/modules/projects'
import { kickBuild, settled } from '@/core/runtime'
import { ACTIVE } from '@/core/orchestrator/runner'

let n = 0
export const uniq = (p = 'x') => `${p}${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 6)}`

export const INVOICE_SPEC = 'Invoice tracker with login, CRUD for clients and invoices, and CSV export.'

export interface Fixture { user: User; tenant: Tenant; workspaceId: string }

/** A verified, onboarded user who owns a workspace (straight through the modules, no web layer). */
export async function makeTenant(plan: PlanKey = 'pro', opts: { role?: 'owner' | 'admin' | 'builder' | 'reviewer' | 'viewer'; policies?: { requirePlanApproval?: boolean; exportRequiresReview?: boolean } } = {}): Promise<Fixture> {
  _resetRateLimits()
  const ownerId = newId('usr')
  await q.exec(`INSERT INTO users (id, email, name, email_verified_at, onboarding_done, password_hash) VALUES ($1,$2,'Owner User', now(), true, NULL)`, [ownerId, `${uniq('o')}@example.test`])
  const owner = (await getUserById(ownerId))!
  const ws = await createWorkspace(owner, 'Acme Builds', { plan, ...(opts.policies ?? {}) })
  if (plan !== 'free') await q.exec('UPDATE subscriptions SET plan=$2 WHERE workspace_id=$1', [ws.id, plan])
  const role = opts.role ?? 'owner'
  let user = owner
  if (role !== 'owner') {
    const uid = newId('usr')
    await q.exec(`INSERT INTO users (id, email, name, email_verified_at, onboarding_done) VALUES ($1,$2,$3, now(), true)`, [uid, `${uniq('m')}@example.test`, `Member ${role}`])
    await q.exec('INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1,$2,$3)', [ws.id, uid, role])
    user = (await getUserById(uid))!
  }
  const tenant = (await resolveTenant(user.id, ws.slug))!
  return { user, tenant, workspaceId: ws.id }
}

/** Another member of the same workspace with the given role. */
export async function addMember(f: Fixture, role: 'owner' | 'admin' | 'builder' | 'reviewer' | 'viewer') {
  const uid = newId('usr')
  await q.exec(`INSERT INTO users (id, email, name, email_verified_at, onboarding_done) VALUES ($1,$2,$3, now(), true)`, [uid, `${uniq('m')}@example.test`, `Member ${role}`])
  await q.exec('INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1,$2,$3)', [f.workspaceId, uid, role])
  const user = (await getUserById(uid))!
  return { user, tenant: (await resolveTenant(uid, f.tenant.workspace.slug))! }
}

export interface MadeProject { project: Project; version: number }

/** A project with the clarifying questions answered (first option each) and requirements v1 approved. */
export async function makeApprovedProject(f: Fixture, spec = INVOICE_SPEC, opts: { stack?: string; answers?: Record<string, string> } = {}): Promise<MadeProject> {
  const project = await createProject(f.tenant, f.user, { name: `Project ${uniq('p')}`, spec, stack: opts.stack })
  const qs = await listQuestions(project.id)
  await answerQuestions(f.tenant, f.user, project, Object.fromEntries(qs.map((x) => [x.key, opts.answers?.[x.key] ?? (x.options as string[])[0]!])))
  const set = await generateRequirements(f.tenant, f.user, project)
  await approveRequirements(f.tenant, f.user, project, set.version)
  return { project, version: set.version }
}

export async function buildStatus(buildId: string) {
  return (await q.one('SELECT status, plan_state, paused, repair_cycles FROM builds WHERE id=$1', [buildId]))!
}

/** Poll until the build matches (default: reached a terminal status). */
export async function waitBuild(buildId: string, pred: (b: { status: string; plan_state: string; paused: boolean }) => boolean = (b) => !(ACTIVE as readonly string[]).includes(b.status), timeoutMs = 180_000) {
  const t0 = Date.now()
  for (;;) {
    const b = await buildStatus(buildId)
    if (pred(b)) { await settled(buildId); return b }
    if (Date.now() - t0 > timeoutMs) throw new Error(`build did not settle: ${JSON.stringify(b)}`)
    await new Promise((r) => setTimeout(r, 150))
  }
}

export const eventTypes = async (buildId: string) => (await q.rows('SELECT type FROM build_events WHERE build_id=$1 ORDER BY seq', [buildId])).map((r) => r.type as string)

/** Wipe every table so a test only ever sees its own rows (the scratch database is ours alone). */
export async function resetDb() {
  await q.exec('TRUNCATE users, workspaces, dev_mail CASCADE')
}

export { kickBuild }
