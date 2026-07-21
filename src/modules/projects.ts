import { createHash } from 'node:crypto'
import { q, withTx, type Tx } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import { audit } from '@/lib/audit'
import { PROMPT_VERSIONS, SCHEMAS, type ContextPack } from '@/core/agents/protocol'
import { promptHashOf } from '@/core/agents/mock'
import { getProvider } from '@/core/runtime'
import { createRepo } from '@/core/repo/store'
import type { User } from './identity'
import { requireVerified } from './identity'
import type { Tenant } from './workspaces'

export const MAX_SPEC_BYTES = 100 * 1024
export const MAX_DOC_BYTES = 10 * 1024 * 1024
const DOC_TYPES = ['text/markdown', 'text/plain']

const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project'

export interface Project {
  id: string; workspaceId: string; slug: string; name: string; stackProfile: 'next_ts' | 'fastapi'; specText: string; specVersion: number
  intakeStatus: 'new' | 'questions' | 'ready'; repoId: string | null; createdAt: Date
}
const toProject = (r: any): Project => ({ id: r.id, workspaceId: r.workspace_id, slug: r.slug, name: r.name, stackProfile: r.stack_profile, specText: r.spec_text, specVersion: r.spec_version, intakeStatus: r.intake_status, repoId: r.repo_id, createdAt: r.created_at })

/** A project of another workspace is "not found", same as one that does not exist. */
export async function getProject(t: Tenant, slugOrId: string): Promise<Project> {
  const r = await q.one('SELECT * FROM projects WHERE workspace_id=$1 AND (slug=$2 OR id=$2) AND archived_at IS NULL', [t.workspace.id, slugOrId])
  if (!r) throw new DomainError('NOT_FOUND', 'Project not found.')
  return toProject(r)
}

export async function listProjects(workspaceId: string) {
  return q.rows(
    `SELECT p.id, p.slug, p.name, p.stack_profile, p.created_at, p.intake_status,
            (SELECT status FROM builds b WHERE b.project_id=p.id ORDER BY b.created_at DESC LIMIT 1) AS last_build_status,
            (SELECT count(*)::int FROM builds b WHERE b.project_id=p.id) AS builds
       FROM projects p WHERE p.workspace_id=$1 AND p.archived_at IS NULL ORDER BY p.created_at DESC`, [workspaceId])
}

export async function addDocument(project: Project, doc: { name: string; mime: string; body: string }, tx?: Tx) {
  const size = Buffer.byteLength(doc.body)
  if (!DOC_TYPES.includes(doc.mime)) throw new DomainError('VALIDATION', 'Only Markdown and plain-text documents are supported in v1 (PDF and image extraction is not built).', { field: 'documents', code: 'unsupported_media_type' })
  if (size > MAX_DOC_BYTES) throw new DomainError('PAYLOAD_TOO_LARGE', 'A document can be at most 10 MiB.', { field: 'documents' })
  if (doc.body.includes('\0')) throw new DomainError('VALIDATION', 'That file is not text.', { field: 'documents' })
  const sql = 'INSERT INTO project_documents (id, project_id, name, mime, size, body) VALUES ($1,$2,$3,$4,$5,$6)'
  const params = [newId('doc'), project.id, doc.name.slice(0, 120), doc.mime, size, doc.body]
  if (tx) await tx.query(sql, params); else await q.exec(sql, params)
}

/** The spec the agents see: the typed spec plus uploaded documents, each delimited as untrusted content. */
export async function effectiveSpec(projectId: string): Promise<string> {
  const p = await q.one('SELECT spec_text FROM projects WHERE id=$1', [projectId])
  const docs = await q.rows('SELECT name, body FROM project_documents WHERE project_id=$1 ORDER BY created_at', [projectId])
  return [p.spec_text, ...docs.map((d) => `\n<<untrusted document "${d.name}">>\n${d.body}\n<</untrusted document>>`)].join('\n')
}

export async function createProject(t: Tenant, actor: User, input: { name: string; spec: string; stack?: string; documents?: { name: string; mime: string; body: string }[] }): Promise<Project> {
  if (!t.can('edit_spec')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can create projects.')
  requireVerified(actor, 'create a project')
  if (t.workspace.status !== 'active') throw new DomainError('INVALID_STATE', 'This workspace is paused.')
  const name = input.name.trim()
  if (name.length < 2 || name.length > 80) throw new DomainError('VALIDATION', 'Project names are 2 to 80 characters.', { field: 'name' })
  const spec = input.spec.replace(/\r\n/g, '\n').trim()
  if (spec.length < 20) throw new DomainError('VALIDATION', 'Describe what to build in at least a sentence or two.', { field: 'spec' })
  if (Buffer.byteLength(spec) > MAX_SPEC_BYTES) throw new DomainError('PAYLOAD_TOO_LARGE', 'The spec can be at most 100 KiB.', { field: 'spec' })
  const stack = input.stack === 'fastapi' ? 'fastapi' : 'next_ts'
  const id = newId('prj')
  let slug = slugify(name)
  for (let i = 0; await q.one('SELECT 1 AS x FROM projects WHERE workspace_id=$1 AND slug=$2', [t.workspace.id, slug]); i++) {
    if (i > 8) throw new DomainError('CONFLICT', 'Could not find a free address for this project.', { field: 'name', code: 'slug_taken' })
    slug = `${slugify(name)}-${Math.random().toString(36).slice(2, 6)}`
  }
  await withTx(async (tx) => {
    await tx.query('INSERT INTO projects (id, workspace_id, slug, name, stack_profile, spec_text, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, t.workspace.id, slug, name, stack, spec, actor.id])
    await createRepo(id, tx)
    await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'project.create', target: id, detail: { name } }, tx)
  })
  const project = (await getProject(t, id))
  for (const d of input.documents ?? []) await addDocument(project, d)
  await runIntakeQuestions(project)
  return getProject(t, id)
}

// ---- intake: clarifying questions --------------------------------------------------------------------------------

function emptyContext(project: { name: string; stackProfile: string }, spec: string, answers: Record<string, string>): ContextPack {
  return { project: { name: project.name, stackProfile: project.stackProfile, spec, answers }, decisions: {}, requirements: [], conventions: '', files: {}, repoMap: [], dependencyDiffs: [], elided: [] }
}

async function callIntake(project: Project, mode: 'questions' | 'requirements', answers: Record<string, string>) {
  const spec = await effectiveSpec(project.id)
  const res = await getProvider().complete({ role: 'intake', promptVersion: PROMPT_VERSIONS.intake, promptHash: promptHashOf('intake', PROMPT_VERSIONS.intake), input: { mode }, context: emptyContext(project, spec, answers) })
  const parsed = SCHEMAS.intake.safeParse(res.output)
  if (!parsed.success) throw new DomainError('VALIDATION', 'The intake agent returned malformed output.', { code: 'protocol_error' })
  return parsed.data
}

export async function runIntakeQuestions(project: Project) {
  const out = await callIntake(project, 'questions', {})
  const qs = (out.questions ?? []).slice(0, 8)
  await withTx(async (tx) => {
    await tx.query('DELETE FROM intake_questions WHERE project_id=$1', [project.id])
    let pos = 0
    for (const qq of qs) await tx.query('INSERT INTO intake_questions (id, project_id, key, prompt, options, position) VALUES ($1,$2,$3,$4,$5::jsonb,$6)', [newId('qst'), project.id, qq.key, qq.prompt, JSON.stringify(qq.options), pos++])
    await tx.query(`UPDATE projects SET intake_status=$2 WHERE id=$1`, [project.id, qs.length ? 'questions' : 'ready'])
  })
  return { questions: qs.length, warnings: out.warnings ?? [] }
}

export async function listQuestions(projectId: string) {
  return q.rows('SELECT id, key, prompt, options, answer, position FROM intake_questions WHERE project_id=$1 ORDER BY position', [projectId])
}

export async function answerQuestions(t: Tenant, actor: User, project: Project, answers: Record<string, string>) {
  if (!t.can('edit_spec')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can answer intake questions.')
  const qs = await listQuestions(project.id)
  for (const qq of qs) {
    const a = answers[qq.key]
    if (a === undefined || a === '') continue
    if (!(qq.options as string[]).includes(a)) throw new DomainError('VALIDATION', `"${a}" is not one of the options for "${qq.prompt}".`, { field: qq.key })
    await q.exec('UPDATE intake_questions SET answer=$2 WHERE id=$1', [qq.id, a])
  }
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'intake.answer', target: project.id })
}

// ---- requirement sets ------------------------------------------------------------------------------------------------------

export interface RequirementSet { id: string; version: number; status: 'draft' | 'approved' | 'superseded'; note: string; createdAt: Date; approvedAt: Date | null; specHash: string }
const toSet = (r: any): RequirementSet => ({ id: r.id, version: r.version, status: r.status, note: r.note, createdAt: r.created_at, approvedAt: r.approved_at, specHash: r.spec_hash })

export async function listSets(projectId: string): Promise<RequirementSet[]> {
  return (await q.rows('SELECT * FROM requirement_sets WHERE project_id=$1 ORDER BY version DESC', [projectId])).map(toSet)
}
export async function getSet(projectId: string, version: number) {
  const r = await q.one('SELECT * FROM requirement_sets WHERE project_id=$1 AND version=$2', [projectId, version])
  if (!r) throw new DomainError('NOT_FOUND', 'Requirement version not found.')
  return toSet(r)
}
export async function latestSet(projectId: string) {
  const r = await q.one('SELECT * FROM requirement_sets WHERE project_id=$1 ORDER BY version DESC LIMIT 1', [projectId])
  return r ? toSet(r) : null
}
export async function approvedSet(projectId: string) {
  const r = await q.one(`SELECT * FROM requirement_sets WHERE project_id=$1 AND status='approved' ORDER BY version DESC LIMIT 1`, [projectId])
  return r ? toSet(r) : null
}
export async function listRequirements(setId: string) {
  return q.rows('SELECT id, ref, kind, statement, acceptance, priority FROM requirements WHERE set_id=$1 ORDER BY position, ref', [setId])
}

/** Ask the intake agent for requirements v1 from the spec and the answers. Requires every question to be answered. */
export async function generateRequirements(t: Tenant, actor: User, project: Project): Promise<RequirementSet> {
  if (!t.can('edit_spec')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can generate requirements.')
  const qs = await listQuestions(project.id)
  if (qs.some((x) => x.answer === null)) throw new DomainError('VALIDATION', 'Answer every clarifying question first.', { code: 'unresolved_questions' })
  const answers = Object.fromEntries(qs.map((x) => [x.key, x.answer as string]))
  const out = await callIntake(project, 'requirements', answers)
  const reqs = out.requirements ?? []
  if (!reqs.length) throw new DomainError('VALIDATION', 'The intake agent produced no requirements.', { code: 'protocol_error' })
  const specHash = createHash('sha256').update(await effectiveSpec(project.id)).digest('hex').slice(0, 16)
  const id = newId('req')
  const warnings = out.warnings ?? []
  const next = await withTx(async (tx) => {
    const v = ((await tx.one('SELECT COALESCE(max(version),0)::int AS v FROM requirement_sets WHERE project_id=$1', [project.id]))!.v as number) + 1
    await tx.query(`INSERT INTO requirement_sets (id, project_id, version, status, spec_hash, answers, note, created_by) VALUES ($1,$2,$3,'draft',$4,$5::jsonb,$6,$7)`, [id, project.id, v, specHash, JSON.stringify(answers), warnings.join(' '), actor.id])
    let pos = 0
    for (const r of reqs) await tx.query('INSERT INTO requirements (id, set_id, ref, kind, statement, acceptance, priority, position) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)', [newId('rq'), id, r.ref, r.kind, r.statement, JSON.stringify(r.acceptance), r.priority, pos++])
    await tx.query(`UPDATE projects SET intake_status='ready' WHERE id=$1`, [project.id])
    await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'requirements.generate', target: id, detail: { version: v } }, tx)
    return v
  })
  return getSet(project.id, next)
}

export async function approveRequirements(t: Tenant, actor: User, project: Project, version: number) {
  if (!t.can('edit_spec')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can approve requirements.')
  const set = await getSet(project.id, version)
  if (set.status === 'approved') throw new DomainError('CONFLICT', 'This version is already approved.', { code: 'already_approved' })
  if (set.status === 'superseded') throw new DomainError('CONFLICT', 'This version was superseded by a newer one.', { code: 'superseded' })
  const unresolved = (await listQuestions(project.id)).filter((x) => x.answer === null)
  if (unresolved.length) throw new DomainError('VALIDATION', 'Answer the clarifying questions before approving.', { code: 'unresolved_questions' })
  await withTx(async (tx) => {
    await tx.query(`UPDATE requirement_sets SET status='superseded' WHERE project_id=$1 AND status='approved'`, [project.id])
    await tx.query(`UPDATE requirement_sets SET status='approved', approved_by=$2, approved_at=now() WHERE id=$1`, [set.id, actor.id])
    await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'requirements.approve', target: set.id, detail: { version } }, tx)
  })
}

export interface RequirementEdit { ref: string; statement?: string; acceptance?: string[]; remove?: boolean }

/**
 * Edit requirements. A draft is edited in place; editing an approved set creates the next draft version (the approved
 * one stays in force until the new one is approved). `expectedVersion` guards against two people editing at once (409).
 */
export async function editRequirements(t: Tenant, actor: User, project: Project, expectedVersion: number, edits: RequirementEdit[]): Promise<RequirementSet> {
  if (!t.can('edit_spec')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can edit requirements.')
  const latest = await latestSet(project.id)
  if (!latest) throw new DomainError('NOT_FOUND', 'There are no requirements yet.')
  if (latest.version !== expectedVersion) throw new DomainError('VERSION_CONFLICT', `Version ${latest.version} exists now; you were editing ${expectedVersion}. Reload and edit again.`, { code: 'stale' })
  return withTx(async (tx) => {
    let target = latest
    if (latest.status !== 'draft') {
      const id = newId('req')
      await tx.query(`INSERT INTO requirement_sets (id, project_id, version, status, spec_hash, answers, note, created_by) SELECT $1, project_id, version+1, 'draft', spec_hash, answers, 'Edited from version ' || version, $2 FROM requirement_sets WHERE id=$3`, [id, actor.id, latest.id])
      await tx.query('INSERT INTO requirements (id, set_id, ref, kind, statement, acceptance, priority, position) SELECT $1 || \'_\' || ref, $1, ref, kind, statement, acceptance, priority, position FROM requirements WHERE set_id=$2', [id, latest.id])
      target = { ...latest, id, version: latest.version + 1, status: 'draft' }
    }
    for (const e of edits) {
      const row = await tx.one('SELECT id, statement, acceptance FROM requirements WHERE set_id=$1 AND ref=$2', [target.id, e.ref])
      if (!row) throw new DomainError('NOT_FOUND', `Requirement ${e.ref} does not exist.`)
      if (e.remove) { await tx.query('DELETE FROM requirements WHERE id=$1', [row.id]); continue }
      if (e.statement !== undefined) {
        const s = e.statement.trim()
        if (s.length < 5 || s.length > 600) throw new DomainError('VALIDATION', 'A requirement statement is 5 to 600 characters.', { field: 'statement' })
        await tx.query('UPDATE requirements SET statement=$2 WHERE id=$1', [row.id, s])
      }
      if (e.acceptance) {
        // keep each criterion's derived smoke check when its text is unchanged; new text becomes a plain criterion
        const old = (row.acceptance as { text: string; smoke?: unknown }[]).filter(Boolean)
        const merged = e.acceptance.map((text) => ({ text: text.trim(), ...(old.find((o) => o.text === text.trim())?.smoke ? { smoke: old.find((o) => o.text === text.trim())!.smoke } : {}) })).filter((c) => c.text)
        await tx.query('UPDATE requirements SET acceptance=$2::jsonb WHERE id=$1', [row.id, JSON.stringify(merged)])
      }
    }
    await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'requirements.edit', target: target.id, detail: { version: target.version, refs: edits.map((e) => e.ref) } }, tx)
    return { ...target }
  })
}

/** Which tasks of the last finished build trace to the requirements that differ between two versions. */
export async function impactedTasks(projectId: string, fromVersion: number, toVersion: number) {
  const a = await getSet(projectId, fromVersion), b = await getSet(projectId, toVersion)
  const [ra, rb] = await Promise.all([listRequirements(a.id), listRequirements(b.id)])
  const fa = new Map(ra.map((r) => [r.ref as string, JSON.stringify([r.statement, r.acceptance])]))
  const fb = new Map(rb.map((r) => [r.ref as string, JSON.stringify([r.statement, r.acceptance])]))
  const changed = [...new Set([...fa.keys(), ...fb.keys()])].filter((ref) => fa.get(ref) !== fb.get(ref)).sort()
  const build = await q.one(`SELECT id FROM builds WHERE project_id=$1 AND requirement_set_id=$2 ORDER BY created_at DESC LIMIT 1`, [projectId, a.id])
  const tasks = build ? await q.rows(`SELECT key, title, status, requirement_refs FROM tasks WHERE build_id=$1 AND requirement_refs && $2::text[] ORDER BY position`, [build.id, changed]) : []
  return { changed, tasks: tasks.map((x) => ({ key: x.key as string, title: x.title as string, status: x.status as string, refs: (x.requirement_refs as string[]).filter((r) => changed.includes(r)) })), build: build?.id as string | undefined }
}

export async function renameProject(t: Tenant, actor: User, project: Project, name: string) {
  if (!t.can('edit_spec')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can rename projects.')
  const n = name.trim()
  if (n.length < 2 || n.length > 80) throw new DomainError('VALIDATION', 'Project names are 2 to 80 characters.', { field: 'name' })
  await q.exec('UPDATE projects SET name=$2 WHERE id=$1', [project.id, n])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'project.rename', target: project.id })
}

export async function updateSpec(t: Tenant, actor: User, project: Project, spec: string) {
  if (!t.can('edit_spec')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can edit specs.')
  const s = spec.replace(/\r\n/g, '\n').trim()
  if (s.length < 20) throw new DomainError('VALIDATION', 'The spec is too short.', { field: 'spec' })
  if (Buffer.byteLength(s) > MAX_SPEC_BYTES) throw new DomainError('PAYLOAD_TOO_LARGE', 'The spec can be at most 100 KiB.', { field: 'spec' })
  await q.exec('UPDATE projects SET spec_text=$2, spec_version=spec_version+1 WHERE id=$1', [project.id, s])
  await runIntakeQuestions({ ...project, specText: s })
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'spec.update', target: project.id })
}

export async function archiveProject(t: Tenant, actor: User, project: Project, password: string, verify: (uid: string, pw: string) => Promise<void>) {
  if (!t.can('policies')) throw new DomainError('FORBIDDEN', 'Only admins can delete projects.')
  await verify(actor.id, password)
  const active = await q.one(`SELECT 1 AS x FROM builds WHERE project_id=$1 AND status IN ('planning','building','assembling','verifying','repairing')`, [project.id])
  if (active) throw new DomainError('CONFLICT', 'Cancel the running build first.', { code: 'build_active' })
  await q.exec('UPDATE projects SET archived_at=now() WHERE id=$1', [project.id])
  await q.exec('UPDATE api_keys SET revoked_at=now() WHERE project_id=$1 AND revoked_at IS NULL', [project.id])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'project.delete', target: project.id })
}
