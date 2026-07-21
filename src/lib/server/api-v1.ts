import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { q } from '@/lib/db'
import { DomainError, isDomainError, toProblem } from '@/lib/errors'
import { enforceRateLimit } from '@/lib/rate-limit'
import { authenticateKey, type KeyAuth, type Scope } from '@/modules/keys'
import { getUserById } from '@/modules/identity'
import { resolveTenant, type Tenant } from '@/modules/workspaces'
import type { User } from '@/modules/identity'
import { getProject, listRequirements, getSet, approvedSet, type Project } from '@/modules/projects'
import { getBuild, getVerification, issueCommand, listChangeSets, listEventsFor, listTasks, startBuild } from '@/modules/builds'
import { getBuildReport } from '@/modules/builds'
import { listDir, readFile, commitLog } from '@/modules/code'

/**
 * REST API for project-scoped API keys. The key acts as the member who created it (so their role still applies), and
 * only ever reaches its own project. Commands answer 202 and are applied by the orchestrator at a safe point.
 */
export interface ApiCtx { key: KeyAuth; tenant: Tenant; user: User; project: Project; req: NextRequest; url: URL; body: any; rid: string }
type Handler = (c: ApiCtx, params: string[]) => Promise<{ status: number; body?: unknown }>

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json', 'cache-control': 'no-store', ...headers } })
const need = (c: ApiCtx, scope: Scope) => { if (!c.key.scopes.includes(scope)) throw new DomainError('FORBIDDEN', `This key lacks the ${scope} scope.`, { code: 'insufficient_scope', scope }) }

const page = (rows: any[], url: URL, idOf: (r: any) => string | number, limit = 50) => {
  const n = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? limit) || limit))
  const slice = rows.slice(0, n)
  return { data: slice, next_cursor: rows.length > n ? String(idOf(slice.at(-1))) : null }
}

const routes: { method: string; pattern: RegExp; handler: Handler }[] = []
const route = (method: string, path: string, handler: Handler) => routes.push({ method, pattern: new RegExp('^' + path.replace(/\{[^}]+\}/g, '([^/]+)') + '/?$'), handler })

route('GET', '/project', async (c) => { need(c, 'projects:read'); return { status: 200, body: { id: c.project.id, slug: c.project.slug, name: c.project.name, stack_profile: c.project.stackProfile } } })

route('GET', '/requirements', async (c) => {
  need(c, 'projects:read')
  const v = c.url.searchParams.get('version')
  const set = v ? await getSet(c.project.id, Number(v)) : (await approvedSet(c.project.id)) ?? null
  if (!set) throw new DomainError('NOT_FOUND', 'No requirements yet.')
  return { status: 200, body: { version: set.version, status: set.status, requirements: (await listRequirements(set.id)).map((r) => ({ id: r.ref, kind: r.kind, statement: r.statement, acceptance: (r.acceptance as { text: string }[]).map((a) => a.text) })) } }
})

route('POST', '/builds', async (c) => {
  need(c, 'builds:run')
  const id = await startBuild(c.tenant, c.user, c.project, { scenario: c.body?.scenario === 'clean' ? 'clean' : 'realistic', requirePlanApproval: typeof c.body?.require_plan_approval === 'boolean' ? c.body.require_plan_approval : undefined, delta: Boolean(c.body?.delta) })
  return { status: 202, body: { id, status: 'planning' } }
})

route('GET', '/builds', async (c) => {
  need(c, 'projects:read')
  const after = c.url.searchParams.get('cursor')
  const rows = await q.rows(`SELECT id, number, status, plan_state, created_at, finished_at FROM builds WHERE project_id=$1 AND ($2::int IS NULL OR number < $2) ORDER BY number DESC LIMIT 101`, [c.project.id, after ? Number(after) : null])
  const p = page(rows, c.url, (r) => r.number)
  return { status: 200, body: { data: p.data.map((r) => ({ id: r.id, number: r.number, status: r.status, plan_state: r.plan_state, created_at: r.created_at, finished_at: r.finished_at })), next_cursor: p.next_cursor } }
})

const ownBuild = async (c: ApiCtx, id: string) => { const b = await getBuild(c.tenant, id); if (b.projectId !== c.project.id) throw new DomainError('NOT_FOUND', 'Build not found.'); return b }

route('GET', '/builds/{id}', async (c, [id]) => {
  need(c, 'projects:read')
  const b = await ownBuild(c, id!)
  return { status: 200, body: { id: b.id, number: b.number, status: b.status, plan_state: b.planState, paused: b.paused, base_commit: b.baseCommit, head_commit: b.headCommit, repair_cycles: b.repairCycles, spent: { tokens: b.spentTokens, cost_micros: b.spentCostMicros, sandbox_seconds: b.sandboxSeconds }, budgets: b.budgets, result: b.result ? { reason: b.result.reason ?? null, last_failure: b.result.lastFailureHash ?? null } : null } }
})
route('GET', '/builds/{id}/tasks', async (c, [id]) => { need(c, 'projects:read'); const b = await ownBuild(c, id!); const t = await listTasks(b.id); const ids = new Map(t.map((x) => [x.id as string, x.key as string])); return { status: 200, body: { data: t.map((x) => ({ key: x.key, title: x.title, kind: x.kind, owner_agent: x.owner_agent, status: x.status, depends_on: (x.blocked_by as string[]).map((i) => ids.get(i)), requirement_ids: x.requirement_refs, attempt: x.attempt })) } } })
route('GET', '/builds/{id}/events', async (c, [id]) => { need(c, 'projects:read'); const b = await ownBuild(c, id!); const after = Number(c.url.searchParams.get('after') ?? 0) || 0; const ev = await listEventsFor(b.id, after, 200); return { status: 200, body: { data: ev.map((e) => ({ seq: e.seq, type: e.type, task_id: e.task_id, category: e.category, payload: e.payload, created_at: e.created_at })), next_after: ev.length ? ev.at(-1)!.seq : after } } })
route('GET', '/builds/{id}/changesets', async (c, [id]) => { need(c, 'projects:read'); const b = await ownBuild(c, id!); return { status: 200, body: { data: (await listChangeSets(b.id)).map((x) => ({ id: x.id, task: x.task_key, status: x.status, round: x.round, verdict: x.verdict, files_changed: x.files_changed, additions: x.additions, deletions: x.deletions, base_commit: x.base_commit, machine_generated: true })) } } })
route('GET', '/builds/{id}/verification', async (c, [id]) => { need(c, 'projects:read'); const b = await ownBuild(c, id!); const v = await getVerification(b.id); return { status: 200, body: { data: v.map((r) => ({ id: r.run.id, status: r.run.status, commit: r.run.commit_hash, checks: r.checks.map((k: any) => ({ name: k.name, status: k.status, duration_ms: k.duration_ms, tests: k.tests.map((t: any) => ({ name: t.name, status: t.status, requirement_id: t.requirement_ref })) })) })) } } })
route('GET', '/builds/{id}/report', async (c, [id]) => { need(c, 'projects:read'); const b = await ownBuild(c, id!); return { status: 200, body: await getBuildReport(b.id) } })
for (const [path, kind] of [['plan/approve', 'approve_plan'], ['pause', 'pause'], ['resume', 'resume'], ['cancel', 'cancel']] as const) {
  route('POST', `/builds/{id}/${path}`, async (c, [id]) => { need(c, 'builds:run'); const b = await ownBuild(c, id!); const cmd = await issueCommand(c.tenant, c.user, b.id, kind); return { status: 202, body: { command: cmd } } })
}
route('GET', '/repo/tree', async (c) => {
  need(c, 'projects:read')
  const ref = c.url.searchParams.get('ref') ?? 'main', path = c.url.searchParams.get('path') ?? ''
  const d = await listDir(c.project.repoId!, ref, path)
  return { status: 200, body: { commit: d.commit.hash, entries: d.entries, machine_generated: true } }
})
route('GET', '/repo/blob', async (c) => {
  need(c, 'projects:read')
  const f = await readFile(c.project.repoId!, c.url.searchParams.get('ref') ?? 'main', c.url.searchParams.get('path') ?? '')
  if (f.kind === 'missing') throw new DomainError('NOT_FOUND', 'No such file.')
  return { status: 200, body: { path: f.path, commit: f.commit.hash, content: f.content, machine_generated: true } }
})
route('GET', '/repo/commits', async (c) => { need(c, 'projects:read'); const l = await commitLog(c.project.repoId!, c.url.searchParams.get('ref') ?? 'main', 50); return { status: 200, body: { data: l.map((x) => ({ hash: x.hash, message: x.message.split('\n')[0], author: x.authorRef, created_at: x.createdAt })) } } })
route('GET', '/traceability', async (c) => {
  need(c, 'projects:read')
  const b = await q.one('SELECT id FROM builds WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1', [c.project.id])
  if (!b) throw new DomainError('NOT_FOUND', 'No builds yet.')
  const r = await getBuildReport(b.id)
  return { status: 200, body: { build: b.id, coverage: r.coverage, requirements: r.requirements.map((x) => ({ id: x.ref, kind: x.kind, status: x.status, tasks: x.tasks.map((t) => t.key), files: x.files, tests: x.tests })) } }
})

/** Entry point used by the catch-all route handler. */
export async function handleApi(req: NextRequest, segments: string[]): Promise<Response> {
  const rid = req.headers.get('x-request-id') ?? randomUUID()
  const hdr = { 'x-request-id': rid }
  try {
    const bearer = req.headers.get('authorization')
    const key = await authenticateKey(bearer?.startsWith('Bearer ') ? bearer.slice(7).trim() : null)
    if (!key) throw new DomainError('UNAUTHENTICATED', 'Missing, invalid or revoked API key.')
    const isRead = req.method === 'GET'
    const rl = enforceRateLimit(isRead ? 'api-read' : 'api-write', key.keyId, isRead ? 600 : 60, 60)
    const url = new URL(req.url)
    const path = '/' + segments.join('/')
    const match = routes.find((r) => r.method === req.method && r.pattern.test(path))
    if (!match) {
      throw new DomainError('NOT_FOUND', 'No such endpoint for this method.')
    }
    const creator = (await q.one('SELECT created_by FROM api_keys WHERE id=$1', [key.keyId]))?.created_by as string | null
    const user = creator ? await getUserById(creator) : null
    if (!user || user.status !== 'active') throw new DomainError('UNAUTHENTICATED', 'The key owner is no longer active.')
    const ws = await q.one('SELECT slug FROM workspaces WHERE id=$1', [key.workspaceId])
    const tenant = await resolveTenant(user.id, ws!.slug)
    if (!tenant) throw new DomainError('FORBIDDEN', 'The key owner is no longer a member of this workspace.')
    let body: unknown
    if (req.method === 'POST') {
      const text = await req.text()
      if (text.length > 100 * 1024) throw new DomainError('PAYLOAD_TOO_LARGE', 'Body too large.')
      if (text) { try { body = JSON.parse(text) } catch { throw new DomainError('VALIDATION', 'Malformed JSON.', { code: 'bad_json' }) } }
    }
    const project = await getProject(tenant, key.projectId)
    const params = (match.pattern.exec(path) ?? []).slice(1)
    const out = await match.handler({ key, tenant, user, project, req, url, body, rid }, params)
    return json(out.status, out.body, { ...hdr, 'ratelimit-limit': String(isRead ? 600 : 60), 'ratelimit-remaining': String(rl.remaining), 'ratelimit-reset': String(rl.resetSeconds) })
  } catch (e) {
    const p = toProblem(e, rid)
    const extra: Record<string, string> = { ...hdr }
    if (isDomainError(e) && e.code === 'RATE_LIMITED') extra['retry-after'] = String(e.extra.retry_after ?? 30)
    if (!isDomainError(e)) console.error('[api]', rid, e)
    return json(p.status, p.body, extra)
  }
}
