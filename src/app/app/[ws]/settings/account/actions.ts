'use server'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { run, str, bool, type ActionState } from '@/lib/server/actions'
import { actionTenant, applyTheme } from '@/lib/server/session'
import { getUserById, updatePreferences, updateProfile } from '@/modules/identity'
import { deleteWorkspace, renameWorkspace, updatePolicies } from '@/modules/workspaces'

export async function accountAction(ws: string, _: ActionState, fd: FormData) {
  return run(async () => {
    const { user } = await actionTenant(ws)
    await updateProfile(user.id, { name: str(fd, 'name') })
    await updatePreferences(user.id, { language: str(fd, 'language') || 'en', timezone: str(fd, 'timezone') || 'UTC', theme: (str(fd, 'theme') || 'system') as never, notify_review: bool(fd, 'notify_review'), notify_build: bool(fd, 'notify_build'), notify_verify: bool(fd, 'notify_verify'), stack: (str(fd, 'stack') || 'next_ts') as never })
    await applyTheme((await getUserById(user.id))!)
    revalidatePath('/app', 'layout')
    return { ok: true, message: 'Saved.' }
  })
}
export async function renameAction(ws: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await renameWorkspace(tenant, user, str(fd, 'name')); revalidatePath('/app', 'layout'); return { ok: true, message: 'Workspace renamed.' } })
}
export async function deleteWorkspaceAction(ws: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await deleteWorkspace(tenant, user, String(fd.get('password') ?? ''), str(fd, 'confirm')); redirect('/app') })
}
export async function policiesAction(ws: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await updatePolicies(tenant, user, { requirePlanApproval: bool(fd, 'require_plan_approval'), exportRequiresReview: bool(fd, 'export_requires_review') }); revalidatePath('/app', 'layout'); return { ok: true, message: 'Policies saved.' } })
}
