import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { request } from 'node:http'
import { hash as argonHash } from '@node-rs/argon2'
import { NextRequest } from 'next/server'
import { q } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { _resetRateLimits } from '@/lib/rate-limit'
import { handleApi } from '@/lib/server/api-v1'
import { createApiKey, revokeApiKey } from '@/modules/keys'
import { startBuild, getBuild, getBuildReport } from '@/modules/builds'
import { acceptExport, connectGithub, createExport, decideExport, downloadExport, listExports } from '@/modules/exports'
import { createPreview, getPreview, shareLink, stopPreviewFor } from '@/modules/previews'
import { getAnalytics, getDashboard, searchAudit } from '@/modules/insights'
import { listDir, readFile, commitLog } from '@/modules/code'
import { reviewQueue } from '@/modules/reviews'
import { closeIngress, ingressPort, mintToken, PREVIEW_TTL_MS } from '@/core/preview'
import { listZip } from '@/core/zip'
import { addMember, makeApprovedProject, makeTenant, resetDb, waitBuild, type Fixture } from '../helpers/fixtures'
import { signup } from '@/modules/identity'
import { createWorkspace, resolveTenant } from '@/modules/workspaces'
import { deactivateAccount, getUserById } from '@/modules/identity'
import { createProject } from '@/modules/projects'

const err = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as DomainError | null
let f: Fixture, project: Awaited<ReturnType<typeof makeApprovedProject>>['project'], buildId: string

beforeAll(async () => {
  await resetDb()
  f = await makeTenant('pro')
  await q.exec('UPDATE users SET password_hash=$2 WHERE id=$1', [f.user.id, await argonHash('owner-password-123', { memoryCost: 19456, timeCost: 2, parallelism: 1 })])
  project = (await makeApprovedProject(f)).project
  buildId = await startBuild(f.tenant, f.user, project, { scenario: 'clean', requirePlanApproval: false })
  expect((await waitBuild(buildId)).status).toBe('succeeded')
}, 180_000)
afterAll(async () => { await closeIngress() })

/** HTTP to the preview ingress with an explicit Host header (the sub-domain is the preview id). */
function ingress(port: number, host: string, path: string, cookie?: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, headers: { host: `${host}:${port}`, ...(cookie ? { cookie } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: b })) })
    r.on('error', reject); r.end()
  })
}

describe('previews', () => {
  it('only a verified build previews; links are signed, expire and never reach the app with Anvil cookies', async () => {
    const viewer = await addMember(f, 'viewer')
    expect((await err(createPreview(viewer.tenant, viewer.user, buildId)))?.code).toBe('FORBIDDEN')
    const draft = await makeApprovedProject(f)
    const notBuilt = await startBuild(f.tenant, f.user, draft.project, { scenario: 'clean', requirePlanApproval: true })
    expect((await err(createPreview(f.tenant, f.user, notBuilt)))?.extra.code).toBe('not_verified')
    const id = await createPreview(f.tenant, f.user, buildId)
    expect((await getPreview(f.tenant, id)).status).toBe('running')
    const link = await shareLink(f.tenant, f.user, id)
    const url = new URL(link.url)
    expect(url.hostname).toBe(`${id}.localhost`)
    const port = Number(url.port), host = url.hostname
    expect((await ingress(port, host, '/')).status).toBe(401)
    expect((await ingress(port, host, '/?t=forged.token.value')).status).toBe(401)
    expect((await ingress(port, host, `/?t=${mintToken('prv_other')}`)).status).toBe(401) // a token for another preview
    expect((await ingress(port, host, `/?t=${mintToken(id, -1000)}`)).status).toBe(401) // expired
    const first = await ingress(port, host, `/${url.search}`)
    expect(first.status).toBe(302)
    const cookie = String(first.headers['set-cookie']).split(';')[0]!
    const page = await ingress(port, host, '/', cookie)
    expect(page.status).toBe(200)
    expect(page.body).toContain('Machine-generated preview from Anvil')
    expect(String(page.headers['content-security-policy'])).toContain("default-src 'self'")
    expect(page.headers['x-anvil-machine-generated']).toBe('true')
    const health = await ingress(port, host, '/healthz', cookie)
    expect(JSON.parse(health.body)).toEqual({ status: 'ok' })
    expect((await ingress(port, 'prv_unknown.localhost', '/', cookie)).status).toBe(401)
    expect((await ingress(port, 'example.com', '/', cookie)).status).toBe(404)
    await stopPreviewFor(f.tenant, f.user, id)
    expect((await getPreview(f.tenant, id)).status).toBe('stopped')
    expect((await ingress(port, host, '/', cookie)).status).toBe(410)
    expect((await err(shareLink(f.tenant, f.user, id)))?.extra.code).toBe('preview_not_running')
    expect(await ingressPort()).toBe(port)
    expect(PREVIEW_TTL_MS()).toBeGreaterThan(0)
  }, 120_000)

  it('another workspace cannot see a preview', async () => {
    const other = await makeTenant('pro')
    const id = await createPreview(f.tenant, f.user, buildId)
    expect((await err(getPreview(other.tenant, id)))?.code).toBe('NOT_FOUND')
    await stopPreviewFor(f.tenant, f.user, id)
  }, 60_000)
})

describe('exports', () => {
  const PW = 'owner-password-123'
  it('need the password; an owner exports at once, a builder waits for a reviewer, and the code stays labelled until a person accepts it', async () => {
    expect((await err(createExport(f.tenant, f.user, buildId, { kind: 'zip', password: 'wrong' })))?.code).toBe('PASSWORD_REQUIRED')
    const id = await createExport(f.tenant, f.user, buildId, { kind: 'zip', password: PW })
    const owned = (await listExports(f.workspaceId)).find((e) => e.id === id)!
    expect(owned).toMatchObject({ status: 'ready', kind: 'zip', human_accepted_at: null })
    const { name, bytes } = await downloadExport(f.tenant, id)
    expect(name).toMatch(/machine-generated\.zip$/)
    const names = listZip(bytes)
    expect(names).toEqual(expect.arrayContaining(['MACHINE_GENERATED.md', 'ANVIL_BUILD_REPORT.json', 'src/server.ts', 'package.json']))
    await acceptExport(f.tenant, f.user, id)
    expect((await listExports(f.workspaceId)).find((e) => e.id === id)!.human_accepted_at).not.toBeNull()
    expect((await err(acceptExport(f.tenant, f.user, id)))?.code).toBe('CONFLICT')

    const builder = await addMember(f, 'builder'), reviewer = await addMember(f, 'reviewer')
    await q.exec(`UPDATE users SET password_hash=(SELECT password_hash FROM users WHERE id=$1) WHERE id IN ($2,$3)`, [f.user.id, builder.user.id, reviewer.user.id])
    const pending = await createExport(builder.tenant, builder.user, buildId, { kind: 'zip', password: PW })
    expect((await listExports(f.workspaceId)).find((e) => e.id === pending)!.status).toBe('pending_review')
    expect((await reviewQueue(f.workspaceId)).exports.map((e: any) => e.id)).toContain(pending)
    expect((await err(downloadExport(builder.tenant, pending)))?.extra.code).toBe('not_ready')
    expect((await err(decideExport(builder.tenant, builder.user, pending, 'approve')))?.code).toBe('FORBIDDEN')
    await decideExport(reviewer.tenant, reviewer.user, pending, 'approve', 'Looks fine')
    expect((await downloadExport(builder.tenant, pending)).bytes.length).toBeGreaterThan(500)
    expect((await err(decideExport(reviewer.tenant, reviewer.user, pending, 'reject')))?.extra.code).toBe('already_decided')
    const rejected = await createExport(builder.tenant, builder.user, buildId, { kind: 'zip', password: PW })
    await decideExport(reviewer.tenant, reviewer.user, rejected, 'reject', 'Not yet')
    expect((await listExports(f.workspaceId)).find((e) => e.id === rejected)).toMatchObject({ status: 'rejected', review_comment: 'Not yet' })
    // with the policy off the builder exports directly
    await q.exec('UPDATE workspaces SET export_requires_review=false WHERE id=$1', [f.workspaceId])
    const direct = await createExport((await resolveTenant(builder.user.id, f.tenant.workspace.slug))!, builder.user, buildId, { kind: 'zip', password: PW })
    expect((await listExports(f.workspaceId)).find((e) => e.id === direct)!.status).toBe('ready')
    await q.exec('UPDATE workspaces SET export_requires_review=true WHERE id=$1', [f.workspaceId])
    // expiry
    await q.exec(`UPDATE exports SET expires_at = now() - interval '1 minute' WHERE id=$1`, [id])
    expect((await err(downloadExport(f.tenant, id)))?.extra.code).toBe('expired')
    // another workspace
    const other = await makeTenant('pro')
    expect((await err(downloadExport(other.tenant, pending)))?.code).toBe('NOT_FOUND')
    // the audit log keeps the destination
    const audit = await searchAudit(f.workspaceId, { kind: 'export' })
    expect(audit.find((a) => a.action === 'export.request')!.detail).toMatchObject({ kind: 'zip', destination: 'zip' })
  })

  it('GitHub export is a separate, explicit connection and is simulated', async () => {
    expect((await err(createExport(f.tenant, f.user, buildId, { kind: 'github', password: PW })))?.extra.code).toBe('github_not_connected')
    const builder = await addMember(f, 'builder')
    expect((await err(connectGithub(builder.tenant, builder.user, 'acme', PW)))?.code).toBe('FORBIDDEN')
    expect((await err(connectGithub(f.tenant, f.user, 'not valid!', PW)))?.extra.field).toBe('login')
    await connectGithub(f.tenant, f.user, 'acme-inc', PW)
    const id = await createExport(f.tenant, f.user, buildId, { kind: 'github', password: PW, repoName: 'Invoice Tracker' })
    const e = (await listExports(f.workspaceId)).find((x) => x.id === id)!
    expect(e.result).toMatchObject({ simulated: true, repository: 'acme-inc/Invoice-Tracker', branch: 'main' })
    expect(e.result.commits.length).toBeGreaterThanOrEqual(10)
    expect(e.result.note).toMatch(/nothing was sent/i)
  })
})

describe('REST API with project-scoped keys', () => {
  const call = async (key: string | null, method: string, path: string, body?: unknown) => {
    const req = new NextRequest(`http://localhost:3000/api/v1${path}`, { method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
    const res = await handleApi(req, path.split('?')[0]!.split('/').filter(Boolean))
    return { status: res.status, headers: res.headers, body: res.status === 204 ? null : await res.json() }
  }
  let key: string, writeKey: string
  beforeAll(async () => {
    _resetRateLimits()
    key = (await createApiKey({ workspaceId: f.workspaceId, projectId: project.id, name: 'read', scopes: ['projects:read'], actor: { id: f.user.id, label: 'o' } })).secret
    writeKey = (await createApiKey({ workspaceId: f.workspaceId, projectId: project.id, name: 'run', scopes: ['projects:read', 'builds:run'], actor: { id: f.user.id, label: 'o' } })).secret
  })

  it('rejects missing, forged and revoked keys with problem+json, and enforces scopes', async () => {
    const none = await call(null, 'GET', '/project')
    expect(none.status).toBe(401); expect(none.headers.get('content-type')).toContain('application/problem+json'); expect(none.body).toMatchObject({ code: 'UNAUTHENTICATED' })
    expect((await call('anv_forged-forged-forged-forged', 'GET', '/project')).status).toBe(401)
    expect((await call(key, 'POST', '/builds', { scenario: 'clean' }))).toMatchObject({ status: 403, body: { code: 'insufficient_scope', scope: 'builds:run' } })
    const temp = await createApiKey({ workspaceId: f.workspaceId, projectId: project.id, name: 'temp', scopes: ['projects:read'], actor: { id: f.user.id, label: 'o' } })
    expect((await call(temp.secret, 'GET', '/project')).status).toBe(200)
    await revokeApiKey(f.workspaceId, temp.id, { id: f.user.id, label: 'o' })
    expect((await call(temp.secret, 'GET', '/project')).status).toBe(401)
    expect((await call(key, 'GET', '/nope')).status).toBe(404)
  })

  it('reads project, requirements, builds, tasks, events, change sets, verification, code and traceability', async () => {
    expect((await call(key, 'GET', '/project')).body).toMatchObject({ id: project.id, slug: project.slug })
    const reqs = (await call(key, 'GET', '/requirements')).body
    expect(reqs.version).toBe(1); expect(reqs.requirements[0]).toMatchObject({ id: 'R-1', kind: 'story' }); expect(reqs.requirements[0].acceptance.length).toBeGreaterThan(0)
    const list = (await call(key, 'GET', '/builds?limit=1')).body
    expect(list.data[0].id).toBe(buildId)
    const one = (await call(key, 'GET', `/builds/${buildId}`)).body
    expect(one).toMatchObject({ status: 'succeeded', plan_state: 'approved' }); expect(one.spent.tokens).toBeGreaterThan(0)
    const tasks = (await call(key, 'GET', `/builds/${buildId}/tasks`)).body.data
    expect(tasks.find((t: any) => t.key === 'entity-invoice').depends_on).toEqual(['data', 'auth'])
    const ev1 = (await call(key, 'GET', `/builds/${buildId}/events?after=0`)).body
    expect(ev1.data[0].seq).toBe(1); expect(ev1.next_after).toBeGreaterThan(5)
    expect((await call(key, 'GET', `/builds/${buildId}/events?after=${ev1.next_after}`)).body.data.length).toBeLessThan(ev1.data.length)
    const cs = (await call(key, 'GET', `/builds/${buildId}/changesets`)).body.data
    expect(cs.every((c: any) => c.machine_generated === true)).toBe(true)
    const ver = (await call(key, 'GET', `/builds/${buildId}/verification`)).body.data[0]
    expect(ver.checks.map((c: any) => c.name)).toContain('boot')
    expect((await call(key, 'GET', `/builds/${buildId}/report`)).body.coverage.verified).toBeGreaterThan(0)
    const tree = (await call(key, 'GET', '/repo/tree?path=src')).body
    expect(tree).toMatchObject({ machine_generated: true }); expect(tree.entries.map((e: any) => e.name)).toContain('server.ts')
    expect((await call(key, 'GET', '/repo/blob?path=src/server.ts')).body.content).toContain('buildServer')
    expect((await call(key, 'GET', '/repo/blob?path=src/missing.ts')).status).toBe(404)
    expect((await call(key, 'GET', '/repo/blob?path=../../etc/passwd')).status).toBe(422)
    expect((await call(key, 'GET', '/repo/commits')).body.data.length).toBeGreaterThan(5)
    expect((await call(key, 'GET', '/traceability')).body.requirements.find((r: any) => r.id === 'R-1').tasks).toContain('entity-client')
    const ok = await call(key, 'GET', '/project')
    expect(ok.headers.get('ratelimit-limit')).toBe('600')
  })

  it('starts and steers a build with a run-scoped key; a second start is a 409 and keys never cross projects', async () => {
    const mine = await makeApprovedProject(f)
    const k = (await createApiKey({ workspaceId: f.workspaceId, projectId: mine.project.id, name: 'run', scopes: ['projects:read', 'builds:run'], actor: { id: f.user.id, label: 'o' } })).secret
    const start = await call(k, 'POST', '/builds', { scenario: 'clean', require_plan_approval: true })
    expect(start.status).toBe(202)
    const id = start.body.id as string
    expect((await call(k, 'POST', '/builds', { scenario: 'clean' })).body).toMatchObject({ status: 409, code: 'build_active', build: id })
    await waitBuild(id, (b) => b.plan_state === 'awaiting_approval')
    expect((await call(k, 'POST', `/builds/${id}/plan/approve`)).status).toBe(202)
    expect((await call(k, 'POST', `/builds/${id}/pause`)).status).toBe(202)
    await waitBuild(id, (b) => b.paused)
    expect((await call(k, 'POST', `/builds/${id}/resume`)).status).toBe(202)
    expect((await waitBuild(id)).status).toBe('succeeded')
    expect((await call(k, 'POST', `/builds/${id}/cancel`)).status).toBe(409)
    // a key for another project cannot see this build, nor the first project's
    expect((await call(key, 'GET', `/builds/${id}`)).status).toBe(404)
    expect((await call(k, 'GET', `/builds/${buildId}`)).status).toBe(404)
    expect((await call(writeKey, 'POST', '/builds', { not: 'json' }) ).status).toBeLessThan(500)
  }, 120_000)

  it('stops working when the key owner leaves the workspace or the workspace is paused', async () => {
    const admin = await addMember(f, 'admin')
    const k = await createApiKey({ workspaceId: f.workspaceId, projectId: project.id, name: 'admin key', scopes: ['projects:read'], actor: { id: admin.user.id, label: 'a' } })
    expect((await call(k.secret, 'GET', '/project')).status).toBe(200)
    await q.exec('UPDATE workspaces SET status=$2 WHERE id=$1', [f.workspaceId, 'paused'])
    expect((await call(k.secret, 'GET', '/project')).status).toBe(401)
    await q.exec('UPDATE workspaces SET status=$2 WHERE id=$1', [f.workspaceId, 'active'])
    await q.exec('DELETE FROM memberships WHERE user_id=$1', [admin.user.id])
    expect((await call(k.secret, 'GET', '/project')).status).toBe(403)
  })
})

describe('reports and browsing', () => {
  it('dashboard, analytics, audit and code browsing answer from real data', async () => {
    const d = await getDashboard(f.workspaceId, 'pro')
    expect(d.projects).toBeGreaterThanOrEqual(1); expect(d.builds_month).toBeGreaterThanOrEqual(1); expect(d.tokens_month).toBeGreaterThan(0)
    const a = await getAnalytics(f.workspaceId, 30)
    expect(a.successRate).not.toBeNull(); expect(a.byStatus.succeeded).toBeGreaterThanOrEqual(1); expect(a.coverage.verified).toBeGreaterThan(0); expect(a.costMicros).toBeGreaterThan(0)
    expect((await searchAudit(f.workspaceId, { q: 'build.start' })).length).toBeGreaterThan(0)
    expect((await searchAudit(f.workspaceId, { q: "100%_'; DROP TABLE users; --" })).length).toBe(0) // special characters are data
    expect((await searchAudit(f.workspaceId, { kind: 'requirements' })).every((r) => r.action.startsWith('requirements.'))).toBe(true)
    const b = await getBuild(f.tenant, buildId)
    const dir = await listDir(b.repoId, 'main', 'src')
    expect(dir.entries.find((e) => e.name === 'routes')).toMatchObject({ type: 'dir', path: 'src/routes' })
    const file = await readFile(b.repoId, b.headCommit!.slice(0, 12), 'src/routes/client.ts')
    expect(file.kind === 'file' && file.content).toContain('registerCrud')
    expect((await readFile(b.repoId, 'main', 'nope.ts')).kind).toBe('missing')
    await expect(readFile(b.repoId, 'main', '../x')).rejects.toThrow()
    await expect(listDir(b.repoId, 'deadbeef00', '')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect((await commitLog(b.repoId, 'main', 3)).length).toBe(3)
    expect((await getBuildReport(buildId)).tasks.done).toBeGreaterThanOrEqual(8)
  })
})

describe('account lifecycle and builds', () => {
  it('deactivating an account cancels its running builds and stops its API keys', async () => {
    const email = `life${Date.now()}@example.test`
    const { userId } = await signup({ name: 'Life Cycle', email, password: 'correct horse battery' })
    await q.exec('UPDATE users SET email_verified_at=now(), onboarding_done=true WHERE id=$1', [userId])
    const user = (await getUserById(userId))!
    const ws = await createWorkspace(user, 'Lifecycle')
    const tenant = (await resolveTenant(userId, ws.slug))!
    const fx = { user, tenant, workspaceId: ws.id } as Fixture
    const made = await makeApprovedProject(fx)
    const key = await createApiKey({ workspaceId: ws.id, projectId: made.project.id, name: 'k', scopes: ['projects:read'], actor: { id: userId, label: 'x' } })
    const id = await startBuild(tenant, user, made.project, { scenario: 'clean', requirePlanApproval: true })
    await waitBuild(id, (b) => b.plan_state === 'awaiting_approval')
    await deactivateAccount(user, 'correct horse battery')
    const b = await q.one('SELECT status, cancel_reason FROM builds WHERE id=$1', [id])
    expect(b).toMatchObject({ status: 'cancelled', cancel_reason: 'account' })
    expect((await q.one('SELECT status FROM workspaces WHERE id=$1', [ws.id])).status).toBe('paused')
    const res = await handleApi(new NextRequest('http://localhost:3000/api/v1/project', { headers: { authorization: `Bearer ${key.secret}` } }), ['project'])
    expect(res.status).toBe(401)
    void createProject
  }, 60_000)
})
