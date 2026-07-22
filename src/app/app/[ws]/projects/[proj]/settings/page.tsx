import type { Metadata } from 'next'
import Link from 'next/link'
import { Card } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { ConfirmDialog } from '@/components/ui/misc'
import { Field, Input } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { getProject } from '@/modules/projects'
import { deleteProjectAction, renameProjectAction } from '../../actions'

export const metadata: Metadata = { title: 'Project settings' }
export const dynamic = 'force-dynamic'

export default async function ProjectSettings({ params }: { params: Promise<{ ws: string; proj: string }> }) {
  const { ws, proj } = await params
  const { tenant } = await requireTenant(ws, `projects/${proj}/settings`)
  const project = await getProject(tenant, proj)
  return (
    <div className="grid max-w-2xl gap-6">
      <Card title="Name"><ActionForm action={renameProjectAction.bind(null, ws, proj)} submit="Rename" variant="secondary" size="sm" className="grid gap-3"><Field label="Project name" htmlFor="name"><Input id="name" name="name" defaultValue={project.name} disabled={!tenant.can('edit_spec')} /></Field></ActionForm></Card>
      <Card title="Stack and policies"><p className="text-sm text-ink-2">Stack: {project.stackProfile === 'fastapi' ? 'FastAPI + Python' : 'Next.js + TypeScript'} (fixed when the project is created). Plan approval and export review are workspace policies: <Link href={`/app/${ws}/settings/account`} className="text-accent underline">Account settings</Link>. API keys for this project are made in <Link href={`/app/${ws}/settings/security`} className="text-accent underline">Security</Link>.</p><p className="mt-2 text-[13px] text-muted">The generated apps of this build are dependency-free TypeScript or Python programs, so installs work offline; see the docs for what that means for the stack names.</p></Card>
      {tenant.can('policies') && (
        <Card title="Delete project" className="border-bad/40"><p className="text-sm text-ink-2">Archives the project: it leaves the list, its API keys are revoked and no new builds can start. A running build must be cancelled first.</p>
          <div className="mt-3"><ConfirmDialog trigger="Delete project" title={`Delete ${project.name}?`}><ActionForm action={deleteProjectAction.bind(null, ws, proj)} submit="Delete forever" variant="danger" className="grid gap-3"><Field label="Your password" htmlFor="pw"><Input id="pw" name="password" type="password" autoComplete="current-password" required /></Field></ActionForm></ConfirmDialog></div></Card>
      )}
    </div>
  )
}
