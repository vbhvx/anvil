import { q } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import { audit } from '@/lib/audit'
import { snapshot } from '@/core/repo/store'
import { makeZip } from '@/core/zip'
import { GENERATED_BANNER } from '@/core/agents/model'
import { enforceRateLimit } from '@/lib/rate-limit'
import { getBuild, getBuildReport } from './builds'
import { notifyWorkspace } from './notifications'
import type { User } from './identity'
import { verifyPassword } from './identity'
import type { Tenant } from './workspaces'

export const EXPORT_TTL_MS = 24 * 3600_000

/** GitHub is a simulated adapter: it records the repository and commits that a real push would create. No request leaves the process. */
export async function connectGithub(t: Tenant, actor: User, login: string, password: string) {
  if (!t.can('keys')) throw new DomainError('FORBIDDEN', 'Only admins can connect GitHub export.')
  await verifyPassword(actor.id, password)
  const l = login.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(l)) throw new DomainError('VALIDATION', 'Enter a GitHub user or organisation name.', { field: 'login' })
  await q.exec('UPDATE github_connections SET revoked_at=now() WHERE workspace_id=$1 AND revoked_at IS NULL', [t.workspace.id])
  await q.exec('INSERT INTO github_connections (id, workspace_id, account_login, connected_by) VALUES ($1,$2,$3,$4)', [newId('ghc'), t.workspace.id, l, actor.id])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'github.connect', detail: { login: l, simulated: true } })
}
export async function disconnectGithub(t: Tenant, actor: User) {
  if (!t.can('keys')) throw new DomainError('FORBIDDEN', 'Only admins can disconnect GitHub export.')
  await q.exec('UPDATE github_connections SET revoked_at=now() WHERE workspace_id=$1 AND revoked_at IS NULL', [t.workspace.id])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'github.disconnect' })
}
export const githubConnection = (workspaceId: string) => q.one('SELECT id, account_login, connected_at FROM github_connections WHERE workspace_id=$1 AND revoked_at IS NULL', [workspaceId])

export async function createExport(t: Tenant, actor: User, buildId: string, input: { kind: 'zip' | 'github'; password: string; repoName?: string }) {
  if (!t.can('export')) throw new DomainError('FORBIDDEN', 'Your role cannot export code.')
  await verifyPassword(actor.id, input.password)
  enforceRateLimit('export', t.workspace.id, 20, 86_400)
  const b = await getBuild(t, buildId)
  if (!['succeeded', 'partial'].includes(b.status) || !b.headCommit) throw new DomainError('VALIDATION', 'Only a finished build can be exported.', { code: 'build_not_finished' })
  if (input.kind === 'github' && !(await githubConnection(t.workspace.id))) throw new DomainError('VALIDATION', 'Connect GitHub export in Security first.', { code: 'github_not_connected', field: 'kind' })
  const needsReview = t.workspace.exportRequiresReview && !t.can('approve')
  const id = newId('exp')
  const target = input.kind === 'github' ? { repo: (input.repoName?.trim() || b.projectSlug).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) } : {}
  await q.exec(`INSERT INTO exports (id, build_id, project_id, workspace_id, kind, status, commit_hash, target, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`, [id, b.id, b.projectId, t.workspace.id, input.kind, needsReview ? 'pending_review' : 'ready', b.headCommit, JSON.stringify(target), actor.id])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'export.request', target: id, detail: { kind: input.kind, destination: input.kind === 'github' ? target : 'zip', build: b.id, review: needsReview } })
  if (needsReview) {
    await notifyWorkspace(t.workspace.id, 'notify_review', { kind: 'review_requested', title: `Export waiting for review: ${b.projectName} build #${b.number}`, body: `${actor.name} asked to export as ${input.kind}.`, link: `/app/${t.workspace.slug}/reviews` }, { roles: ['owner', 'admin', 'reviewer'] })
  } else {
    await fulfil(t, id, actor.id)
  }
  return id
}

async function fulfil(t: Tenant, exportId: string, reviewer: string | null) {
  const e = (await q.one('SELECT * FROM exports WHERE id=$1', [exportId]))!
  const b = await getBuild(t, e.build_id)
  const files = await snapshot(b.repoId, e.commit_hash)
  if (e.kind === 'zip') {
    const report = await getBuildReport(b.id)
    const withNotes = new Map(files)
    withNotes.set('ANVIL_BUILD_REPORT.json', JSON.stringify({ banner: GENERATED_BANNER, build: b.number, status: b.status, commit: e.commit_hash, coverage: report.coverage, checks: report.checks }, null, 2) + '\n')
    const zip = makeZip(withNotes)
    await q.exec(`UPDATE exports SET status='ready', archive=$2, reviewed_by=COALESCE(reviewed_by,$3), expires_at=now() + ($4 || ' milliseconds')::interval WHERE id=$1`, [exportId, zip, reviewer, String(EXPORT_TTL_MS)])
  } else {
    const gh = (await githubConnection(t.workspace.id))!
    const commits = await q.rows('SELECT hash, message FROM commits WHERE repo_id=$1 ORDER BY created_at', [b.repoId])
    const result = { simulated: true, repository: `${gh.account_login}/${e.target.repo}`, branch: 'main', url: `https://github.example/${gh.account_login}/${e.target.repo}`, commits: commits.map((c) => ({ sha: c.hash.slice(0, 12), message: String(c.message).split('\n')[0] })), files: files.size, note: 'Simulated: nothing was sent to GitHub.' }
    await q.exec(`UPDATE exports SET status='ready', result=$2::jsonb, reviewed_by=COALESCE(reviewed_by,$3), expires_at=now() + ($4 || ' milliseconds')::interval WHERE id=$1`, [exportId, JSON.stringify(result), reviewer, String(EXPORT_TTL_MS)])
  }
}

/** Reviewer decision on an export waiting for review. A second decision gets 409. */
export async function decideExport(t: Tenant, actor: User, exportId: string, decision: 'approve' | 'reject', comment = '') {
  if (!t.can('approve')) throw new DomainError('FORBIDDEN', 'Only reviewers, admins and owners can approve exports.')
  const r = await q.one(`UPDATE exports SET status=$3, reviewed_by=$4, review_comment=$5 WHERE id=$1 AND workspace_id=$2 AND status='pending_review' RETURNING id, requested_by`, [exportId, t.workspace.id, decision === 'approve' ? 'ready' : 'rejected', actor.id, comment.slice(0, 500)])
  if (!r) {
    const ex = await q.one('SELECT status FROM exports WHERE id=$1 AND workspace_id=$2', [exportId, t.workspace.id])
    if (!ex) throw new DomainError('NOT_FOUND', 'Export not found.')
    throw new DomainError('CONFLICT', `This export is already ${String(ex.status).replace('_', ' ')}.`, { code: 'already_decided' })
  }
  if (decision === 'approve') await fulfil(t, exportId, actor.id)
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: `export.${decision}`, target: exportId, detail: { comment } })
}

/** A person marks the generated code as reviewed. Until then every export is labelled machine-generated and unreviewed. */
export async function acceptExport(t: Tenant, actor: User, exportId: string) {
  if (!t.can('approve')) throw new DomainError('FORBIDDEN', 'Only reviewers, admins and owners can accept generated code.')
  const r = await q.one(`UPDATE exports SET human_accepted_by=$3, human_accepted_at=now() WHERE id=$1 AND workspace_id=$2 AND status='ready' AND human_accepted_by IS NULL RETURNING id`, [exportId, t.workspace.id, actor.id])
  if (!r) throw new DomainError('CONFLICT', 'This export cannot be accepted (not ready, or already accepted).')
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'export.accept', target: exportId })
}

export async function listExports(workspaceId: string) {
  return q.rows(
    `SELECT e.id, e.kind, e.status, e.created_at, e.expires_at, e.target, e.result, e.human_accepted_at, e.review_comment, e.requested_by, u.name AS requested_name, b.number, p.slug AS project_slug, p.name AS project_name, (e.archive IS NOT NULL) AS has_archive
       FROM exports e JOIN builds b ON b.id=e.build_id JOIN projects p ON p.id=e.project_id LEFT JOIN users u ON u.id=e.requested_by WHERE e.workspace_id=$1 ORDER BY e.created_at DESC LIMIT 100`, [workspaceId])
}

/** Download bytes of a ready zip export. Expired exports are 410. */
export async function downloadExport(t: Tenant, exportId: string): Promise<{ name: string; bytes: Buffer }> {
  const e = await q.one(`SELECT e.*, p.slug FROM exports e JOIN projects p ON p.id=e.project_id WHERE e.id=$1 AND e.workspace_id=$2`, [exportId, t.workspace.id])
  if (!e) throw new DomainError('NOT_FOUND', 'Export not found.')
  if (e.status !== 'ready' || e.kind !== 'zip') throw new DomainError('INVALID_STATE', 'This export is not a ready zip.', { code: 'not_ready' })
  if (e.expires_at && new Date(e.expires_at) < new Date()) { await q.exec(`UPDATE exports SET status='expired', archive=NULL WHERE id=$1`, [e.id]); throw new DomainError('TOKEN_EXPIRED', 'This export expired.', { code: 'expired' }) }
  return { name: `${e.slug}-machine-generated.zip`, bytes: e.archive as Buffer }
}
