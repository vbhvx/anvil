'use server'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { DomainError } from '@/lib/errors'
import { run, str, type ActionState } from '@/lib/server/actions'
import { actionTenant } from '@/lib/server/session'
import { addDocument, answerQuestions, approveRequirements, archiveProject, createProject, editRequirements, generateRequirements, getProject, listQuestions, renameProject, updateSpec, type RequirementEdit } from '@/modules/projects'
import { verifyPassword } from '@/modules/identity'
import { issueCommand, startBuild, removeTask, editTask, type CommandKind } from '@/modules/builds'
import { createPreview, shareLink, stopPreviewFor } from '@/modules/previews'
import { createExport, decideExport, acceptExport } from '@/modules/exports'

const back = (ws: string, proj: string, tail = '') => revalidatePath(`/app/${ws}/projects/${proj}${tail}`, 'layout')

export async function createProjectAction(ws: string, _: ActionState, fd: FormData) {
  return run(async () => {
    const { user, tenant } = await actionTenant(ws)
    const documents: { name: string; mime: string; body: string }[] = []
    for (const f of fd.getAll('docs')) {
      if (!(f instanceof File) || f.size === 0) continue
      const mime = f.type || (f.name.endsWith('.md') ? 'text/markdown' : 'text/plain')
      documents.push({ name: f.name, mime: mime.startsWith('text/markdown') || f.name.endsWith('.md') ? 'text/markdown' : mime, body: await f.text() })
    }
    const p = await createProject(tenant, user, { name: str(fd, 'name'), spec: String(fd.get('spec') ?? ''), stack: str(fd, 'stack'), documents })
    redirect(`/app/${ws}/projects/${p.slug}/spec`)
  })
}

export async function updateSpecAction(ws: string, proj: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); const p = await getProject(tenant, proj); await updateSpec(tenant, user, p, String(fd.get('spec') ?? '')); back(ws, proj); return { ok: true, message: 'Spec saved. The clarifying questions were asked again.' } })
}
export async function addDocumentAction(ws: string, proj: string, _: ActionState, fd: FormData) {
  return run(async () => {
    const { tenant } = await actionTenant(ws)
    if (!tenant.can('edit_spec')) throw new DomainError('FORBIDDEN', 'Only builders, admins and owners can add documents.')
    const p = await getProject(tenant, proj)
    const f = fd.get('doc')
    if (!(f instanceof File) || f.size === 0) throw new DomainError('VALIDATION', 'Choose a Markdown or text file.', { field: 'doc' })
    await addDocument(p, { name: f.name, mime: f.name.endsWith('.md') ? 'text/markdown' : f.type || 'text/plain', body: await f.text() })
    back(ws, proj); return { ok: true, message: `${f.name} added.` }
  })
}
export async function answersAction(ws: string, proj: string, _: ActionState, fd: FormData) {
  return run(async () => {
    const { user, tenant } = await actionTenant(ws); const p = await getProject(tenant, proj)
    const qs = await listQuestions(p.id)
    await answerQuestions(tenant, user, p, Object.fromEntries(qs.map((x) => [x.key, str(fd, `q:${x.key}`)])))
    back(ws, proj); return { ok: true, message: 'Answers saved.' }
  })
}
export async function generateAction(ws: string, proj: string, _: ActionState) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); const p = await getProject(tenant, proj); const s = await generateRequirements(tenant, user, p); back(ws, proj); return { ok: true, message: `Requirements version ${s.version} drafted.` } })
}
export async function approveReqAction(ws: string, proj: string, version: number, _: ActionState) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); const p = await getProject(tenant, proj); await approveRequirements(tenant, user, p, version); back(ws, proj); return { ok: true, message: `Version ${version} approved.` } })
}
export async function editReqAction(ws: string, proj: string, version: number, _: ActionState, fd: FormData) {
  return run(async () => {
    const { user, tenant } = await actionTenant(ws); const p = await getProject(tenant, proj)
    const refs = [...new Set([...fd.keys()].map((k) => k.split(':')[1]).filter(Boolean))] as string[]
    const edits: RequirementEdit[] = refs.map((ref) => ({ ref, statement: fd.has(`statement:${ref}`) ? str(fd, `statement:${ref}`) : undefined, acceptance: fd.has(`acceptance:${ref}`) ? String(fd.get(`acceptance:${ref}`)).split('\n').map((x) => x.trim()).filter(Boolean) : undefined, remove: fd.get(`remove:${ref}`) === 'on' }))
    const set = await editRequirements(tenant, user, p, version, edits)
    back(ws, proj)
    redirect(`/app/${ws}/projects/${proj}/spec?v=${set.version}`)
  })
}
export async function startBuildAction(ws: string, proj: string, _: ActionState, fd: FormData) {
  return run(async () => {
    const { user, tenant } = await actionTenant(ws); const p = await getProject(tenant, proj)
    const approval = str(fd, 'approval')
    const id = await startBuild(tenant, user, p, { scenario: str(fd, 'scenario') === 'clean' ? 'clean' : 'realistic', requirePlanApproval: approval === 'default' ? undefined : approval === 'require', delta: fd.get('delta') === 'on' })
    redirect(`/app/${ws}/projects/${proj}/builds/${id}/timeline`)
  })
}
export async function commandAction(ws: string, buildId: string, kind: CommandKind, payload: Record<string, unknown>, _: ActionState) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await issueCommand(tenant, user, buildId, kind, payload); revalidatePath(`/app/${ws}`, 'layout'); return { ok: true, message: kind === 'approve_plan' ? 'Plan approved. The build is starting.' : 'Sent. The build applies it at the next safe point.' } })
}
export async function decisionAction(ws: string, buildId: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await issueCommand(tenant, user, buildId, 'edit_decision', { key: str(fd, 'key'), value: str(fd, 'value') }); revalidatePath(`/app/${ws}`, 'layout'); return { ok: true, message: 'Decision change queued. Tasks that depend on it will be regenerated.' } })
}
export async function humanDecisionAction(ws: string, buildId: string, csId: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await issueCommand(tenant, user, buildId, 'human_decision', { changeSetId: csId, decision: str(fd, 'decision'), comment: str(fd, 'comment') }); revalidatePath(`/app/${ws}`, 'layout'); return { ok: true, message: 'Decision recorded.' } })
}
export async function removeTaskAction(ws: string, buildId: string, key: string, cascade: boolean, _: ActionState) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); const r = await removeTask(tenant, user, buildId, key, cascade); revalidatePath(`/app/${ws}`, 'layout'); return { ok: true, message: `Removed ${r.removed} task${r.removed === 1 ? '' : 's'}.` } })
}
export async function editTaskAction(ws: string, buildId: string, key: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await editTask(tenant, user, buildId, key, { title: str(fd, 'title'), acceptance: String(fd.get('acceptance') ?? '').split('\n') }); revalidatePath(`/app/${ws}`, 'layout'); return { ok: true, message: 'Task updated.' } })
}
export async function renameProjectAction(ws: string, proj: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await renameProject(tenant, user, await getProject(tenant, proj), str(fd, 'name')); back(ws, proj); return { ok: true, message: 'Renamed.' } })
}
export async function deleteProjectAction(ws: string, proj: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await archiveProject(tenant, user, await getProject(tenant, proj), String(fd.get('password') ?? ''), verifyPassword); redirect(`/app/${ws}/projects`) })
}
export async function previewAction(ws: string, proj: string, buildId: string, _: ActionState) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await createPreview(tenant, user, buildId); back(ws, proj); revalidatePath(`/app/${ws}/previews`); return { ok: true, message: 'Preview is running.' } })
}
export async function shareAction(ws: string, previewId: string, _: ActionState) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); const l = await shareLink(tenant, user, previewId); return { ok: true, message: `Share link, valid until ${l.expiresAt.toLocaleString()}.`, data: { secret: l.url } } })
}
export async function stopPreviewAction(ws: string, previewId: string, _: ActionState) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await stopPreviewFor(tenant, user, previewId); revalidatePath(`/app/${ws}`, 'layout'); return { ok: true, message: 'Preview stopped.' } })
}
export async function exportAction(ws: string, buildId: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await createExport(tenant, user, buildId, { kind: str(fd, 'kind') === 'github' ? 'github' : 'zip', password: String(fd.get('password') ?? ''), repoName: str(fd, 'repo') }); revalidatePath(`/app/${ws}`, 'layout'); redirect(`/app/${ws}/exports`) })
}
export async function exportDecisionAction(ws: string, id: string, decision: 'approve' | 'reject', _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await decideExport(tenant, user, id, decision, str(fd, 'comment')); revalidatePath(`/app/${ws}`, 'layout'); return { ok: true, message: decision === 'approve' ? 'Export approved.' : 'Export rejected.' } })
}
export async function acceptExportAction(ws: string, id: string, _: ActionState) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await acceptExport(tenant, user, id); revalidatePath(`/app/${ws}`, 'layout'); return { ok: true, message: 'Marked as reviewed by a person.' } })
}
