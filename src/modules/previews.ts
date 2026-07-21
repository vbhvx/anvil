import { q } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import { audit } from '@/lib/audit'
import { planOf } from '@/lib/plans'
import { getSandbox } from '@/core/runtime'
import { snapshot } from '@/core/repo/store'
import { bootForPreview } from '@/core/sandbox/verify'
import { ingressOrigin, ingressPort, mintToken, PREVIEW_TTL_MS, registerLive, reconcilePreviews, SHARE_TTL_MS, stopPreview } from '@/core/preview'
import { usageFor, getBuild } from './builds'
import type { User } from './identity'
import type { Tenant } from './workspaces'

/** Boot the verified app of a succeeded build in a sandbox run and return the preview row. */
export async function createPreview(t: Tenant, actor: User, buildId: string) {
  if (!t.can('start_build')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can start previews.')
  const b = await getBuild(t, buildId)
  if (b.status !== 'succeeded' || !b.headCommit) throw new DomainError('INVALID_STATE', 'Only a build whose verification passed can be previewed.', { code: 'not_verified' })
  const usage = await usageFor(t.workspace.id, t.workspace.plan)
  if (usage.sandboxMinutes.used >= planOf(t.workspace.plan).sandboxMinutesPerMonth) throw new DomainError('LIMIT_EXCEEDED', 'The monthly sandbox minutes are used up.', { code: 'plan_limit', limit: 'sandbox_minutes' })
  const running = await q.one(`SELECT count(*)::int AS n FROM previews WHERE workspace_id=$1 AND status IN ('starting','running')`, [t.workspace.id])
  if (running.n >= 3) throw new DomainError('CONFLICT', 'Three previews are running. Stop one first.', { code: 'preview_limit' })
  const id = newId('prv')
  await q.exec(`INSERT INTO previews (id, build_id, project_id, workspace_id, status, expires_at, created_by) VALUES ($1,$2,$3,$4,'starting', now() + ($5 || ' milliseconds')::interval, $6)`, [id, b.id, b.projectId, t.workspace.id, String(PREVIEW_TTL_MS()), actor.id])
  const files = await snapshot(b.repoId, b.headCommit)
  const run = await getSandbox().create(id)
  const started = await bootForPreview(run, { profile: b.stackProfile, files })
  if (!started.ok) {
    await run.destroy().catch(() => {})
    await q.exec(`UPDATE previews SET status='failed' WHERE id=$1`, [id])
    throw new DomainError('INVALID_STATE', 'The preview did not start: ' + started.output.slice(-300), { code: 'preview_failed' })
  }
  const timer = setTimeout(() => { void stopPreview(id, 'expired') }, PREVIEW_TTL_MS())
  timer.unref?.()
  registerLive({ id, run, proc: started.proc, timer })
  await q.exec(`UPDATE previews SET status='running', port=$2, pid=$3 WHERE id=$1`, [id, started.proc.port, started.proc.pid ?? null])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'preview.start', target: id, detail: { build: b.id } })
  return id
}

export async function listPreviews(workspaceId: string) {
  await reconcilePreviews()
  return q.rows(
    `SELECT v.id, v.status, v.expires_at, v.created_at, v.build_id, b.number, p.slug AS project_slug, p.name AS project_name
       FROM previews v JOIN builds b ON b.id=v.build_id JOIN projects p ON p.id=v.project_id WHERE v.workspace_id=$1 ORDER BY v.created_at DESC LIMIT 100`, [workspaceId])
}

export async function getPreview(t: Tenant, id: string) {
  await reconcilePreviews()
  const r = await q.one('SELECT * FROM previews WHERE id=$1 AND workspace_id=$2', [id, t.workspace.id])
  if (!r) throw new DomainError('NOT_FOUND', 'Preview not found.')
  return r
}

/** A signed link on the isolated preview origin. It expires; the preview itself expires sooner or later. */
export async function shareLink(t: Tenant, actor: User, id: string, ttlMs = SHARE_TTL_MS) {
  const p = await getPreview(t, id)
  if (p.status !== 'running') throw new DomainError('INVALID_STATE', 'The preview is not running.', { code: 'preview_not_running' })
  const left = new Date(p.expires_at).getTime() - Date.now()
  const ttl = Math.min(ttlMs, left)
  const token = mintToken(id, ttl)
  await q.exec('UPDATE previews SET share_expires_at = now() + ($2 || \' milliseconds\')::interval WHERE id=$1', [id, String(ttl)])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'preview.share', target: id })
  return { url: `${ingressOrigin(await ingressPort(), id)}/?t=${token}`, expiresAt: new Date(Date.now() + ttl) }
}

export async function stopPreviewFor(t: Tenant, actor: User, id: string) {
  if (!t.can('start_build')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can stop previews.')
  await getPreview(t, id)
  await stopPreview(id)
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'preview.stop', target: id })
}
