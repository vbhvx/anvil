'use server'
import { redirect } from 'next/navigation'
import { run, str, bool, type ActionState } from '@/lib/server/actions'
import { actionAuth, applyTheme } from '@/lib/server/session'
import { finishOnboarding, saveProfileStep, savePreferencesStep, saveWorkspaceStep } from '@/modules/onboarding'
import { getUserById } from '@/modules/identity'
import { listWorkspacesForUser } from '@/modules/workspaces'

export async function profileAction(_: ActionState, fd: FormData) {
  return run(async () => { const { user } = await actionAuth(); await saveProfileStep(user, { name: str(fd, 'name'), company: str(fd, 'company'), role: str(fd, 'role') }); redirect('/onboarding/preferences') })
}
export async function preferencesAction(_: ActionState, fd: FormData) {
  return run(async () => {
    const { user } = await actionAuth()
    await savePreferencesStep(user, { stack: str(fd, 'stack') || 'next_ts', theme: str(fd, 'theme') || 'system', notify_review: bool(fd, 'notify_review'), notify_build: bool(fd, 'notify_build'), notify_verify: bool(fd, 'notify_verify') })
    await applyTheme((await getUserById(user.id))!)
    redirect('/onboarding/workspace')
  })
}
export async function workspaceAction(_: ActionState, fd: FormData) {
  return run(async () => { const { user } = await actionAuth(); await saveWorkspaceStep(user, { name: str(fd, 'name'), requirePlanApproval: str(fd, 'plan_approval') !== 'auto', exportRequiresReview: bool(fd, 'export_requires_review') }); redirect('/onboarding/checklist') })
}
export async function finishAction(): Promise<ActionState> {
  return run(async () => {
    const { user } = await actionAuth()
    await finishOnboarding(user)
    const ws = await listWorkspacesForUser(user.id)
    const w = ws.find((x) => x.id === user.lastWorkspaceId) ?? ws[0]!
    redirect(`/app/${w.slug}/dashboard`)
  })
}
