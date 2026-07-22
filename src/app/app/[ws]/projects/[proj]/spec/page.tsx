import type { Metadata } from 'next'
import Link from 'next/link'
import { Card } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Select, Textarea } from '@/components/ui/field'
import { StatusBadge } from '@/components/ui/status'
import { requireTenant } from '@/lib/server/session'
import { approvedSet, getProject, impactedTasks, listQuestions, listRequirements, listSets, latestSet } from '@/modules/projects'
import { listBuilds } from '@/modules/builds'
import { q } from '@/lib/db'
import { addDocumentAction, answersAction, approveReqAction, editReqAction, generateAction, startBuildAction, updateSpecAction } from '../../actions'
import { RequirementList } from './requirements'

export const metadata: Metadata = { title: 'Spec' }
export const dynamic = 'force-dynamic'

export default async function SpecPage({ params, searchParams }: { params: Promise<{ ws: string; proj: string }>; searchParams: Promise<{ v?: string }> }) {
  const { ws, proj } = await params
  const { v } = await searchParams
  const { tenant } = await requireTenant(ws, `projects/${proj}/spec`)
  const project = await getProject(tenant, proj)
  const [qs, sets, docs, approved] = await Promise.all([listQuestions(project.id), listSets(project.id), q.rows('SELECT name, size FROM project_documents WHERE project_id=$1 ORDER BY created_at', [project.id]), approvedSet(project.id)])
  const latest = await latestSet(project.id)
  const shown = (v ? sets.find((s) => s.version === Number(v)) : null) ?? latest
  const reqs = shown ? await listRequirements(shown.id) : []
  const canEdit = tenant.can('edit_spec')
  const unanswered = qs.filter((x) => x.answer === null).length
  const warn = shown?.note ? shown.note : ''
  const lastBuild = (await listBuilds(tenant.workspace.id, { projectId: project.id, limit: 1 }))[0]
  const impact = approved && lastBuild && approved.version > 1 && lastBuild.status !== 'planning' ? await impactedTasks(project.id, (await q.one('SELECT r.version FROM builds b JOIN requirement_sets r ON r.id=b.requirement_set_id WHERE b.id=$1', [lastBuild.id])).version, approved.version).catch(() => null) : null
  return (
    <div className="grid gap-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Spec">
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-bg p-3 text-sm">{project.specText}</pre>
          {docs.length > 0 && <ul className="mt-3 text-sm text-ink-2">{docs.map((d: any) => <li key={d.name}>{d.name} <span className="text-muted">({Math.ceil(d.size / 1024)} KiB, treated as untrusted text)</span></li>)}</ul>}
          {canEdit && (
            <details className="mt-4"><summary className="cursor-pointer text-sm font-medium text-accent">Edit the spec</summary>
              <ActionForm action={updateSpecAction.bind(null, ws, proj)} submit="Save spec" variant="secondary" size="sm" className="mt-3 grid gap-3"><Field label="Spec" htmlFor="spec"><Textarea id="spec" name="spec" rows={6} defaultValue={project.specText} /></Field><p className="text-[13px] text-muted">Saving asks the clarifying questions again. Existing requirement versions are kept.</p></ActionForm>
              <ActionForm action={addDocumentAction.bind(null, ws, proj)} submit="Add document" variant="ghost" size="sm" className="mt-3 grid gap-2"><Field label="Markdown or text file" htmlFor="doc"><input id="doc" name="doc" type="file" accept=".md,.txt" className="text-sm" /></Field></ActionForm>
            </details>
          )}
        </Card>
        <Card title="Clarifying questions" aside={<span className="text-[13px] text-muted">{qs.length - unanswered} of {qs.length} answered</span>}>
          {qs.length === 0 ? <p className="text-ink-2">No questions: the spec was clear enough.</p> : (
            <ActionForm action={answersAction.bind(null, ws, proj)} submit="Save answers" variant="secondary" size="sm" className="grid gap-4">
              {qs.map((x: any) => <Field key={x.id} label={x.prompt} htmlFor={`q-${x.key}`}><Select id={`q-${x.key}`} name={`q:${x.key}`} defaultValue={x.answer ?? ''} disabled={!canEdit}><option value="">Choose...</option>{(x.options as string[]).map((o) => <option key={o} value={o}>{o.replace(/_/g, ' ')}</option>)}</Select></Field>)}
            </ActionForm>
          )}
        </Card>
      </div>

      <Card title="Requirements" aside={<span className="flex flex-wrap items-center gap-2">{sets.length > 1 && <nav aria-label="Versions" className="flex gap-1 text-sm">{sets.map((s) => <Link key={s.id} href={`/app/${ws}/projects/${proj}/spec?v=${s.version}`} aria-current={shown?.id === s.id ? 'page' : undefined} className={`rounded px-2 py-0.5 ${shown?.id === s.id ? 'bg-accent-soft font-medium text-accent' : 'text-ink-2 hover:bg-surface-2'}`}>v{s.version}</Link>)}</nav>}{shown && <StatusBadge status={shown.status} />}</span>}>
        {warn && <p role="note" className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{warn}</p>}
        {!shown ? (
          <div className="grid gap-3"><p className="text-ink-2">{unanswered ? 'Answer the clarifying questions, then draft the requirements.' : 'Ready to draft requirements version 1 from the spec and your answers.'}</p>{canEdit && <ActionForm action={generateAction.bind(null, ws, proj)} submit="Draft requirements" size="sm" className="">{null}</ActionForm>}</div>
        ) : (
          <>
            <p className="mb-3 text-sm text-ink-2">Version {shown.version}{shown.approvedAt ? `, approved ${shown.approvedAt.toLocaleDateString()}` : ''}. User stories, constraints, non-functional requirements and non-goals, each with acceptance criteria. Every R-number links to the tasks, files and tests that cover it once a build has run.</p>
            <RequirementList reqs={reqs} editable={canEdit && shown.id === latest?.id} version={shown.version} action={editReqAction.bind(null, ws, proj, shown.version)} />
            <div className="mt-5 flex flex-wrap gap-3">
              {canEdit && shown.status === 'draft' && <ActionForm action={approveReqAction.bind(null, ws, proj, shown.version)} submit={`Approve version ${shown.version}`} size="sm">{null}</ActionForm>}
              {canEdit && shown.status !== 'draft' && shown.id === latest?.id && <p className="text-[13px] text-muted">Editing an approved version creates the next draft; the approved one stays in force until the new one is approved.</p>}
            </div>
          </>
        )}
      </Card>

      {approved && (
        <Card title="Start a build">
          {impact && impact.changed.length > 0 && (
            <div className="mb-4 rounded-lg bg-info-soft px-3 py-2 text-sm text-info"><p className="font-medium">Version {approved.version} changes {impact.changed.join(', ')}.</p><p>A delta build reruns {impact.tasks.length ? impact.tasks.map((t) => t.key).join(', ') : 'only the tasks that trace to them'} and keeps the rest of the repository.</p></div>
          )}
          {tenant.can('start_build') ? (
            <ActionForm action={startBuildAction.bind(null, ws, proj)} submit="Start build" className="grid max-w-xl gap-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Plan approval" htmlFor="approval"><Select id="approval" name="approval" defaultValue="default"><option value="default">Workspace default ({tenant.workspace.requirePlanApproval ? 'require approval' : 'auto-start'})</option><option value="require">Require approval</option><option value="auto">Auto-start</option></Select></Field>
                <Field label="Mock model behaviour" htmlFor="scenario" hint="The model is a deterministic mock."><Select id="scenario" name="scenario" defaultValue="realistic"><option value="realistic">Realistic: a review revision, a merge conflict, a boot repair</option><option value="clean">Clean: nothing goes wrong</option></Select></Field>
              </div>
              {lastBuild && approved.version > 1 && <label className="flex items-start gap-3 text-sm"><input type="checkbox" name="delta" defaultChecked className="mt-1 size-4 accent-[var(--accent)]" /><span><span className="font-medium">Rebuild only impacted tasks</span><span className="block text-[13px] text-muted">Carries over tasks whose requirements, decisions and parameters did not change.</span></span></label>}
            </ActionForm>
          ) : <p className="text-sm text-ink-2">Your role ({tenant.role}) cannot start builds.</p>}
        </Card>
      )}
    </div>
  )
}
