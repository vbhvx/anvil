import { q, withTx } from '@/lib/db'
import { hashToken, randomToken } from '@/lib/crypto'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import { audit } from '@/lib/audit'
import type { PlanKey } from '@/lib/plans'
import { appUrl, sendMail } from './mail'
import { can, isRole, roleRank, type Permission, type Role } from './rbac'
import type { User } from './identity'
import { verifyPassword } from './identity'

export interface Workspace { id: string; name: string; slug: string; plan: PlanKey; status: 'active' | 'paused' | 'pending_delete'; ownerId: string; requirePlanApproval: boolean; exportRequiresReview: boolean }
export interface Tenant {
  workspace: Workspace
  role: Role
  can: (p: Permission) => boolean
}

const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'workspace'

const toWorkspace = (r: any): Workspace => ({ id: r.id, name: r.name, slug: r.slug, plan: r.plan, status: r.status, ownerId: r.owner_id, requirePlanApproval: r.require_plan_approval, exportRequiresReview: r.export_requires_review })

/** Create a workspace with its owner membership and a Free subscription. */
export async function createWorkspace(user: User, name: string, opts: { plan?: PlanKey; requirePlanApproval?: boolean; exportRequiresReview?: boolean } = {}): Promise<Workspace> {
  const clean = name.trim()
  if (clean.length < 2 || clean.length > 60) throw new DomainError('VALIDATION', 'Workspace names are 2 to 60 characters.', { field: 'name' })
  const id = newId('wsp')
  const base = slugify(clean)
  const plan: PlanKey = opts.plan ?? 'free'
  let slug = base
  for (let i = 0; ; i++) {
    const taken = await q.one('SELECT 1 AS x FROM workspaces WHERE slug=$1', [slug])
    if (!taken) break
    slug = `${base}-${Math.random().toString(36).slice(2, 6)}`
    if (i > 8) throw new DomainError('CONFLICT', 'Could not find a free address for this workspace. Try another name.')
  }
  await withTx(async (tx) => {
    await tx.query('INSERT INTO workspaces (id, name, slug, owner_id, plan, require_plan_approval, export_requires_review) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, clean, slug, user.id, plan, opts.requirePlanApproval ?? true, opts.exportRequiresReview ?? true])
    await tx.query(`INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1,$2,'owner')`, [id, user.id])
    await tx.query('INSERT INTO subscriptions (workspace_id, plan) VALUES ($1,$2)', [id, plan])
    await tx.query('UPDATE users SET last_workspace_id=$2 WHERE id=$1', [user.id, id])
    await audit({ workspaceId: id, actor: { id: user.id, label: user.name }, action: 'workspace.create', target: clean }, tx)
  })
  return { id, name: clean, slug, plan, status: 'active', ownerId: user.id, requirePlanApproval: opts.requirePlanApproval ?? true, exportRequiresReview: opts.exportRequiresReview ?? true }
}

export async function listWorkspacesForUser(userId: string) {
  return q.rows(
    `SELECT w.id, w.name, w.slug, w.plan, w.status, m.role FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
      WHERE m.user_id=$1 AND w.status<>'pending_delete' ORDER BY w.created_at`,
    [userId],
  ) as Promise<{ id: string; name: string; slug: string; plan: PlanKey; status: string; role: Role }[]>
}

/** Membership-gated lookup. A workspace you do not belong to is indistinguishable from one that does not exist. */
export async function resolveTenant(userId: string, slug: string): Promise<Tenant | null> {
  const w = await q.one(
    `SELECT w.*, m.role FROM workspaces w JOIN memberships m ON m.workspace_id=w.id AND m.user_id=$1 WHERE w.slug=$2 AND w.status<>'pending_delete'`,
    [userId, slug],
  )
  if (!w) return null
  const role = w.role as Role
  return { workspace: toWorkspace(w), role, can: (p) => can(role, p) }
}


export async function renameWorkspace(t: Tenant, actor: User, name: string) {
  if (!t.can('members')) throw new DomainError('FORBIDDEN', 'Only admins can rename the workspace.')
  const clean = name.trim()
  if (clean.length < 2 || clean.length > 60) throw new DomainError('VALIDATION', 'Workspace names are 2 to 60 characters.', { field: 'name' })
  await q.exec('UPDATE workspaces SET name=$2 WHERE id=$1', [t.workspace.id, clean])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'workspace.rename', target: clean })
}

export async function deleteWorkspace(t: Tenant, actor: User, password: string, confirmName: string) {
  if (!t.can('delete_workspace')) throw new DomainError('FORBIDDEN', 'Only the owner can delete the workspace.')
  await verifyPassword(actor.id, password)
  if (confirmName.trim() !== t.workspace.name) throw new DomainError('VALIDATION', `Type the workspace name (${t.workspace.name}) to confirm.`, { field: 'confirm' })
  await q.exec('DELETE FROM workspaces WHERE id=$1', [t.workspace.id])
  await q.exec(`UPDATE users SET last_workspace_id=NULL WHERE last_workspace_id=$1`, [t.workspace.id])
}

// ---- members and invitations ----------------------------------------------------------------------------

export async function listMembers(workspaceId: string) {
  return q.rows(`SELECT u.id, u.name, u.email, m.role, m.created_at FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'builder' THEN 2 WHEN 'reviewer' THEN 3 ELSE 4 END, u.name`, [workspaceId])
}
export async function listInvitations(workspaceId: string) {
  return q.rows(`SELECT id, email, role, expires_at, created_at FROM invitations WHERE workspace_id=$1 AND accepted_at IS NULL AND expires_at > now() ORDER BY created_at DESC`, [workspaceId])
}

export async function inviteMember(t: Tenant, actor: User, email: string, role: string) {
  if (!t.can('members')) throw new DomainError('FORBIDDEN', 'Only admins can invite members.')
  if (!isRole(role) || role === 'owner') throw new DomainError('VALIDATION', 'Pick a role: viewer, reviewer, builder or admin.', { field: 'role' })
  if (roleRank(role) >= roleRank(t.role) && t.role !== 'owner') throw new DomainError('FORBIDDEN', 'You cannot invite someone to a role above your own.')
  const e = email.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) throw new DomainError('VALIDATION', 'Enter a valid email.', { field: 'email' })
  const already = await q.one('SELECT 1 AS x FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND lower(u.email)=$2', [t.workspace.id, e])
  if (already) throw new DomainError('CONFLICT', 'That person is already a member.', { field: 'email' })
  const raw = randomToken(32)
  await q.exec(`DELETE FROM invitations WHERE workspace_id=$1 AND lower(email)=$2 AND accepted_at IS NULL`, [t.workspace.id, e])
  await q.exec(`INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by, expires_at) VALUES ($1,$2,$3,$4,$5,$6, now() + interval '7 days')`, [newId('inv'), t.workspace.id, e, role, hashToken(raw), actor.id])
  const link = appUrl(`/invite/${raw}`)
  await sendMail({ to: e, subject: `${actor.name} invited you to ${t.workspace.name} on Anvil`, text: `You were invited as ${role}. Accept here:\n${link}\n\nThe invitation works for 7 days.`, link })
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'member.invite', target: e, detail: { role } })
}

export async function revokeInvitation(t: Tenant, id: string) {
  if (!t.can('members')) throw new DomainError('FORBIDDEN', 'Only admins can manage invitations.')
  await q.exec('DELETE FROM invitations WHERE id=$1 AND workspace_id=$2', [id, t.workspace.id])
}

export async function getInvitation(rawToken: string) {
  const r = await q.one(`SELECT i.id, i.email, i.role, i.workspace_id, i.expires_at, i.accepted_at, w.name AS workspace_name FROM invitations i JOIN workspaces w ON w.id=i.workspace_id WHERE i.token_hash=$1`, [hashToken(rawToken)])
  if (!r || r.accepted_at || new Date(r.expires_at) < new Date()) return null
  return r as { id: string; email: string; role: Role; workspace_id: string; workspace_name: string }
}

export async function acceptInvitation(user: User, rawToken: string) {
  const inv = await getInvitation(rawToken)
  if (!inv) throw new DomainError('TOKEN_INVALID', 'This invitation is no longer valid.')
  if (inv.email.toLowerCase() !== user.email.toLowerCase()) throw new DomainError('FORBIDDEN', `This invitation was sent to ${inv.email}. Log in with that address to accept it.`)
  await withTx(async (tx) => {
    await tx.query(`INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT (workspace_id, user_id) DO NOTHING`, [inv.workspace_id, user.id, inv.role])
    await tx.query('UPDATE invitations SET accepted_at=now() WHERE id=$1', [inv.id])
    await tx.query('UPDATE users SET last_workspace_id=$2 WHERE id=$1', [user.id, inv.workspace_id])
  })
  await audit({ workspaceId: inv.workspace_id, actor: { id: user.id, label: user.name }, action: 'member.join', target: user.email, detail: { role: inv.role } })
  return (await q.one('SELECT slug FROM workspaces WHERE id=$1', [inv.workspace_id])).slug as string
}

export async function changeMemberRole(t: Tenant, actor: User, userId: string, role: string) {
  if (!t.can('members')) throw new DomainError('FORBIDDEN', 'Only admins can change roles.')
  if (!isRole(role)) throw new DomainError('VALIDATION', 'Unknown role.', { field: 'role' })
  const target = await q.one('SELECT role FROM memberships WHERE workspace_id=$1 AND user_id=$2', [t.workspace.id, userId])
  if (!target) throw new DomainError('NOT_FOUND', 'Member not found.')
  if (target.role === 'owner') throw new DomainError('FORBIDDEN', 'The owner role cannot be changed here.')
  if (role === 'owner') throw new DomainError('FORBIDDEN', 'Ownership transfer is not supported.')
  if (t.role !== 'owner' && (roleRank(role) >= roleRank(t.role) || roleRank(target.role) >= roleRank(t.role))) throw new DomainError('FORBIDDEN', 'You cannot change roles at or above your own.')
  await q.exec('UPDATE memberships SET role=$3 WHERE workspace_id=$1 AND user_id=$2', [t.workspace.id, userId, role])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'member.role', target: userId, detail: { from: target.role, to: role } })
}

export async function removeMember(t: Tenant, actor: User, userId: string) {
  const self = userId === actor.id
  if (!self && !t.can('members')) throw new DomainError('FORBIDDEN', 'Only admins can remove members.')
  const target = await q.one('SELECT role FROM memberships WHERE workspace_id=$1 AND user_id=$2', [t.workspace.id, userId])
  if (!target) throw new DomainError('NOT_FOUND', 'Member not found.')
  if (target.role === 'owner') throw new DomainError('FORBIDDEN', 'The owner cannot be removed. Delete the workspace instead.')
  if (!self && t.role !== 'owner' && roleRank(target.role) >= roleRank(t.role)) throw new DomainError('FORBIDDEN', 'You cannot remove someone at or above your own role.')
  await q.exec('DELETE FROM memberships WHERE workspace_id=$1 AND user_id=$2', [t.workspace.id, userId])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: self ? 'member.leave' : 'member.remove', target: userId })
}

export async function updatePolicies(t: Tenant, actor: User, patch: { requirePlanApproval?: boolean; exportRequiresReview?: boolean }) {
  if (!t.can('policies')) throw new DomainError('FORBIDDEN', 'Only admins can change workspace policies.')
  await q.exec('UPDATE workspaces SET require_plan_approval=COALESCE($2, require_plan_approval), export_requires_review=COALESCE($3, export_requires_review) WHERE id=$1', [t.workspace.id, patch.requirePlanApproval ?? null, patch.exportRequiresReview ?? null])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'workspace.policies', detail: patch })
}
