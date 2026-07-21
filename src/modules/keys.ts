import { randomBytes } from 'node:crypto'
import { q } from '@/lib/db'
import { sha256 } from '@/lib/crypto'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import { audit, type AuditActor } from '@/lib/audit'
import type { PlanKey } from '@/lib/plans'

export const SCOPES = ['projects:read', 'projects:write', 'builds:run', 'exports:create'] as const
export type Scope = (typeof SCOPES)[number]
const PREFIX = 'anv_'

export interface KeyAuth { keyId: string; workspaceId: string; projectId: string; plan: PlanKey; scopes: Scope[]; name: string }

/** Keys are project-scoped 256-bit secrets, stored only as a SHA-256 hash and shown once at creation. */
export async function createApiKey(input: { workspaceId: string; projectId: string; name: string; scopes: string[]; actor: AuditActor }) {
  const name = input.name.trim()
  if (!name || name.length > 80) throw new DomainError('VALIDATION', 'Give the key a name of 1 to 80 characters.', { field: 'name' })
  const scopes = [...new Set(input.scopes)].filter((s): s is Scope => (SCOPES as readonly string[]).includes(s))
  if (!scopes.length) throw new DomainError('VALIDATION', 'Pick at least one scope.', { field: 'scopes' })
  const p = await q.one('SELECT id FROM projects WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL', [input.projectId, input.workspaceId])
  if (!p) throw new DomainError('NOT_FOUND', 'Project not found.', { field: 'project' })
  const secret = PREFIX + randomBytes(32).toString('base64url')
  const id = newId('key')
  await q.exec('INSERT INTO api_keys (id, workspace_id, project_id, name, prefix, key_hash, scopes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, input.workspaceId, input.projectId, name, secret.slice(0, 12), sha256(secret), scopes, input.actor.id ?? null])
  await audit({ workspaceId: input.workspaceId, actor: input.actor, action: 'api_key.create', target: id, detail: { name, project: input.projectId, scopes } })
  return { id, secret, prefix: secret.slice(0, 12), name, scopes }
}

export async function listApiKeys(workspaceId: string) {
  return q.rows(
    `SELECT k.id, k.name, k.prefix, k.scopes, k.created_at, k.last_used_at, k.revoked_at, p.name AS project_name, p.slug AS project_slug
       FROM api_keys k JOIN projects p ON p.id=k.project_id WHERE k.workspace_id=$1 ORDER BY k.created_at DESC`, [workspaceId])
}

export async function revokeApiKey(workspaceId: string, keyId: string, actor: AuditActor) {
  const row = await q.one('UPDATE api_keys SET revoked_at=now() WHERE id=$1 AND workspace_id=$2 AND revoked_at IS NULL RETURNING id, name', [keyId, workspaceId])
  if (!row) throw new DomainError('NOT_FOUND', 'Key not found or already revoked.')
  await audit({ workspaceId, actor, action: 'api_key.revoke', target: keyId, detail: { name: row.name } })
}

const touched = new Map<string, number>()

/** Resolve a bearer secret. Revoked keys and keys of paused or pending-deletion workspaces stop working at once. */
export async function authenticateKey(secret: string | null | undefined): Promise<KeyAuth | null> {
  if (!secret || secret.length < 20 || secret.length > 200 || !secret.startsWith(PREFIX)) return null
  const row = await q.one(
    `SELECT k.id, k.name, k.workspace_id, k.project_id, k.scopes, w.plan FROM api_keys k JOIN workspaces w ON w.id=k.workspace_id
      WHERE k.key_hash=$1 AND k.revoked_at IS NULL AND w.status='active'`, [sha256(secret)])
  if (!row) return null
  const last = touched.get(row.id) ?? 0
  if (Date.now() - last > 60_000) { touched.set(row.id, Date.now()); void q.exec('UPDATE api_keys SET last_used_at=now() WHERE id=$1', [row.id]).catch(() => {}) }
  return { keyId: row.id, workspaceId: row.workspace_id, projectId: row.project_id, plan: row.plan, scopes: row.scopes, name: row.name }
}
