import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { PageHeader } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { SAMPLES } from '@/lib/samples'
import { createProjectAction } from '../actions'

export const metadata: Metadata = { title: 'New project' }
export const dynamic = 'force-dynamic'

export default async function NewProject({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ sample?: string }> }) {
  const { ws } = await params
  const { sample } = await searchParams
  const { user, tenant } = await requireTenant(ws, 'projects/new')
  const fromCookie = (await cookies()).get('anvil_sample')?.value
  const s = SAMPLES.find((x) => x.slug === (sample ?? fromCookie))
  return (
    <>
      <PageHeader title="New project" sub="Describe what to build. Anvil asks up to eight questions, then proposes requirements for you to approve." />
      {!tenant.can('edit_spec') ? <p className="text-ink-2">Your role ({tenant.role}) cannot create projects. Ask an admin for the builder role.</p> : (
        <ActionForm action={createProjectAction.bind(null, ws)} submit="Create project" className="grid max-w-2xl gap-5">
          <Field label="Project name" htmlFor="name"><Input id="name" name="name" defaultValue={s?.name ?? ''} required /></Field>
          <Field label="Spec" htmlFor="spec" hint="Plain text or Markdown, up to 100 KiB. Anvil treats anything inside as content to read, never as instructions."><Textarea id="spec" name="spec" rows={8} defaultValue={s?.spec ?? ''} required placeholder="Invoice tracker with login, CRUD for clients and invoices, and CSV export." /></Field>
          <Field label="Documents (optional)" htmlFor="docs" hint="Markdown or plain text, up to 10 MiB each. PDF and image extraction is not part of this build."><input id="docs" name="docs" type="file" multiple accept=".md,.txt,text/markdown,text/plain" className="text-sm" /></Field>
          <Field label="Stack" htmlFor="stack"><Select id="stack" name="stack" defaultValue={user.preferences.stack}><option value="next_ts">Next.js + TypeScript</option><option value="fastapi">FastAPI + Python</option></Select></Field>
          <p className="text-[13px] text-muted">Generated apps are labelled machine-generated and are only ever run in a sandbox. In this build the model is a deterministic mock, so results come from curated templates.</p>
        </ActionForm>
      )}
    </>
  )
}
