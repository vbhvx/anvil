import { q } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import type { User } from './identity'
import { updatePreferences, updateProfile } from './identity'
import { createWorkspace, listWorkspacesForUser } from './workspaces'

export const STEPS = ['profile', 'preferences', 'workspace', 'checklist'] as const
export type Step = (typeof STEPS)[number]
export const isStep = (s: string): s is Step => (STEPS as readonly string[]).includes(s)
export const stepIndex = (s: string) => Math.max(0, STEPS.indexOf(s as Step))

/** Step 1: profile. */
export async function saveProfileStep(user: User, v: { name: string; company: string; role: string }) {
  await updateProfile(user.id, { name: v.name, company: v.company, roleTitle: v.role })
  await q.exec(`UPDATE users SET onboarding_step='preferences' WHERE id=$1 AND onboarding_step='profile'`, [user.id])
}

/** Step 2: preferred stack, theme and which emails to send. */
export async function savePreferencesStep(user: User, v: { stack: string; theme: string; notify_review: boolean; notify_build: boolean; notify_verify: boolean }) {
  await updatePreferences(user.id, { stack: v.stack as 'next_ts' | 'fastapi', theme: v.theme as 'system' | 'light' | 'dark', notify_review: v.notify_review, notify_build: v.notify_build, notify_verify: v.notify_verify })
  await q.exec(`UPDATE users SET onboarding_step='workspace' WHERE id=$1 AND onboarding_step IN ('profile','preferences')`, [user.id])
}

/**
 * Step 3: workspace name and the two default policies (plan approval, export review). Creates the workspace once;
 * going back and resubmitting updates it instead of creating a second one.
 */
export async function saveWorkspaceStep(user: User, v: { name: string; requirePlanApproval: boolean; exportRequiresReview: boolean }): Promise<string> {
  const existing = (await listWorkspacesForUser(user.id)).find((w) => w.role === 'owner')
  let slug: string
  if (existing) {
    const clean = v.name.trim()
    if (clean.length < 2 || clean.length > 60) throw new DomainError('VALIDATION', 'Workspace names are 2 to 60 characters.', { field: 'name' })
    await q.exec('UPDATE workspaces SET name=$2, require_plan_approval=$3, export_requires_review=$4 WHERE id=$1', [existing.id, clean, v.requirePlanApproval, v.exportRequiresReview])
    slug = existing.slug
  } else {
    slug = (await createWorkspace(user, v.name, { plan: 'free', requirePlanApproval: v.requirePlanApproval, exportRequiresReview: v.exportRequiresReview })).slug
  }
  await q.exec(`UPDATE users SET onboarding_step='checklist' WHERE id=$1`, [user.id])
  return slug
}

export async function finishOnboarding(user: User): Promise<void> {
  if (!(await listWorkspacesForUser(user.id)).length) throw new DomainError('INVALID_STATE', 'Create your workspace first.')
  await q.exec('UPDATE users SET onboarding_done=true, onboarding_step=$2 WHERE id=$1', [user.id, 'checklist'])
}

export interface ChecklistItem { key: string; title: string; done: boolean; href?: string; hint: string }

/** Step 4 and the dashboard: the launch checklist, derived from what exists in the workspace. */
export async function getChecklist(user: User, workspaceId: string, slug: string): Promise<ChecklistItem[]> {
  const n = async (sql: string) => ((await q.one(sql, [workspaceId]))!.n as number) > 0
  const base = `/app/${slug}`
  const project = await q.one('SELECT slug FROM projects WHERE workspace_id=$1 AND archived_at IS NULL ORDER BY created_at LIMIT 1', [workspaceId])
  const p = project ? `${base}/projects/${project.slug}` : null
  return [
    { key: 'workspace', title: 'Create a workspace', done: true, hint: 'Done in step 3.' },
    { key: 'verify', title: 'Verify your email', done: user.emailVerified, href: '/verify-email', hint: 'The app needs a verified address.' },
    { key: 'project', title: 'Create your first project', done: await n('SELECT count(*)::int AS n FROM projects WHERE workspace_id=$1 AND archived_at IS NULL'), href: `${base}/projects/new`, hint: 'Paste a spec or open a sample.' },
    { key: 'questions', title: 'Answer the clarifying questions', done: await n(`SELECT count(*)::int AS n FROM projects p WHERE p.workspace_id=$1 AND EXISTS (SELECT 1 FROM intake_questions i WHERE i.project_id=p.id) AND NOT EXISTS (SELECT 1 FROM intake_questions i WHERE i.project_id=p.id AND i.answer IS NULL)`), href: p ? `${p}/spec` : undefined, hint: 'Up to eight questions.' },
    { key: 'requirements', title: 'Approve the requirements', done: await n(`SELECT count(*)::int AS n FROM requirement_sets r JOIN projects p ON p.id=r.project_id WHERE p.workspace_id=$1 AND r.status IN ('approved','superseded') AND r.approved_at IS NOT NULL`), href: p ? `${p}/spec` : undefined, hint: 'Version 1 freezes the stories and acceptance criteria.' },
    { key: 'plan', title: 'Approve the plan', done: await n(`SELECT count(*)::int AS n FROM builds b JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 AND b.plan_state='approved'`), href: p ? `${p}/plan` : undefined, hint: 'Check the task graph, remove what you do not want.' },
    { key: 'build', title: 'Run your first build', done: await n(`SELECT count(*)::int AS n FROM builds b JOIN projects p ON p.id=b.project_id WHERE p.workspace_id=$1 AND b.status IN ('succeeded','partial')`), href: p ? `${p}/builds` : undefined, hint: 'Watch the timeline; read the verification report.' },
    { key: 'preview', title: 'Open the preview', done: await n('SELECT count(*)::int AS n FROM previews WHERE workspace_id=$1'), href: `${base}/previews`, hint: 'Needs a succeeded build.' },
    { key: 'export', title: 'Export the repository', done: await n('SELECT count(*)::int AS n FROM exports WHERE workspace_id=$1'), href: `${base}/exports`, hint: 'Zip or GitHub (simulated).' },
  ]
}
