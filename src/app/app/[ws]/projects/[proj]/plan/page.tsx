import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, Table } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { LinkButton } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status'
import { TaskGraph } from '@/components/task-graph'
import { LiveRefresh } from '@/components/app/live-refresh'
import { requireTenant } from '@/lib/server/session'
import { getProject } from '@/modules/projects'
import { checkPlan, listBuilds, listDecisions, listTasks, getBuild } from '@/modules/builds'
import { commandAction, decisionAction, editTaskAction, removeTaskAction } from '../../actions'
import { ReqChip } from '../spec/requirements'

export const metadata: Metadata = { title: 'Plan' }
export const dynamic = 'force-dynamic'

export default async function PlanPage({ params }: { params: Promise<{ ws: string; proj: string }> }) {
  const { ws, proj } = await params
  const { tenant } = await requireTenant(ws, `projects/${proj}/plan`)
  const project = await getProject(tenant, proj)
  const last = (await listBuilds(tenant.workspace.id, { projectId: project.id, limit: 1 }))[0]
  if (!last) return <Card><p className="text-ink-2">No plan yet. The planner runs when you start a build.</p><div className="mt-3"><LinkButton href={`/app/${ws}/projects/${proj}/spec`} size="sm">Go to the spec</LinkButton></div></Card>
  const build = await getBuild(tenant, last.id)
  const [tasks, decisions] = await Promise.all([listTasks(build.id), listDecisions(build.id, project.id)])
  const byId = new Map(tasks.map((t) => [t.id as string, t.key as string]))
  const problems = await checkPlan(build.id, build.requirementSetId)
  const awaiting = build.planState === 'awaiting_approval'
  const canPlan = tenant.can('approve_plan')
  const base = `/app/${ws}/projects/${proj}/builds/${build.id}`
  const nodes = tasks.filter((t) => t.status !== 'removed').map((t) => ({ key: t.key as string, title: t.title as string, status: t.status as string, deps: (t.blocked_by as string[]).map((i) => byId.get(i)!).filter(Boolean) }))
  const total = tasks.reduce((n, t) => n + (t.estimate_tokens as number), 0)
  return (
    <div className="grid gap-6">
      {['planning', 'building', 'assembling', 'verifying', 'repairing'].includes(build.status) && <div><LiveRefresh ws={ws} build={build.id} /></div>}
      {awaiting && (
        <div role="region" aria-label="Plan approval" className="rounded-2xl border border-warn/40 bg-warn-soft p-5">
          <h2 className="text-lg font-semibold text-warn">The plan is waiting for you</h2>
          <p className="mt-1 text-sm text-ink-2">{tasks.length} tasks, about {total.toLocaleString('en')} tokens. Review the architecture decisions and the task graph, remove or edit tasks, then approve. Nothing is generated until you do.</p>
          {canPlan ? <div className="mt-3 flex flex-wrap gap-3"><ActionForm action={commandAction.bind(null, ws, build.id, 'approve_plan', {})} submit="Approve plan and start" size="sm">{null}</ActionForm><ActionForm action={commandAction.bind(null, ws, build.id, 'reject_plan', {})} submit="Reject plan" variant="secondary" size="sm">{null}</ActionForm></div> : <p className="mt-2 text-sm">Your role ({tenant.role}) cannot approve plans.</p>}
        </div>
      )}
      <Card title={`Task graph for build #${build.number}`} aside={<span className="flex items-center gap-3"><StatusBadge status={build.status} /><Link href={`${base}/timeline`} className="text-sm text-accent underline">Open build</Link></span>}>
        {problems.length > 0 && <ul className="mb-3 grid gap-1 text-sm">{problems.map((p, i) => <li key={i} className={p.level === 'error' ? 'text-bad' : 'text-warn'}>{p.level === 'error' ? 'Problem: ' : 'Warning: '}{p.message}</li>)}</ul>}
        <TaskGraph nodes={nodes} label="Task graph" />
      </Card>
      <Card title="Architecture decisions" aside={<span className="text-[13px] text-muted">Every implementer receives these as constraints</span>}>
        <Table head={['Decision', 'Value', 'Why', 'Set by']} caption="Architecture decisions">{decisions.map((d: any) => <tr key={d.id} className={d.status === 'superseded' ? 'text-muted line-through' : ''}><td className="font-mono text-[13px]">{d.key}</td><td>{d.value}</td><td className="text-ink-2">{d.rationale}</td><td className="text-[13px]">{d.set_by}</td></tr>)}</Table>
        {tenant.can('edit_spec') && ['building', 'repairing'].includes(build.status) || (tenant.can('edit_spec') && build.paused) ? (
          <ActionForm action={decisionAction.bind(null, ws, build.id)} submit="Change decision" variant="secondary" size="sm" className="mt-4 grid max-w-xl gap-3">
            <p className="text-sm text-ink-2">Pause the build first if you want to be sure nothing is mid-flight. Tasks that depend on the decision are regenerated at the next safe point.</p>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Decision" htmlFor="dk"><Select id="dk" name="key"><option value="storage">storage</option><option value="id_format">id_format</option></Select></Field><Field label="New value" htmlFor="dv" hint="storage: file or memory. id_format: uuid or sequence."><Input id="dv" name="value" /></Field></div>
          </ActionForm>
        ) : null}
      </Card>
      <Card title="Tasks">
        <Table head={['Task', 'Agent', 'Depends on', 'Covers', 'Estimate', 'State']} caption="Tasks, as a list">
          {tasks.map((t: any) => (
            <tr key={t.id} className="align-top"><td><span className="font-mono text-[13px]">{t.key}</span><span className="block text-[13px] text-ink-2">{t.title}</span>
              {awaiting && canPlan && (
                <details className="mt-1"><summary className="cursor-pointer text-[13px] text-accent">Edit or remove</summary>
                  <ActionForm action={editTaskAction.bind(null, ws, build.id, t.key)} submit="Save" variant="secondary" size="sm" className="mt-2 grid gap-2"><Field label="Title" htmlFor={`t-${t.key}`}><Input id={`t-${t.key}`} name="title" defaultValue={t.title} /></Field><Field label="Acceptance checks, one per line" htmlFor={`a-${t.key}`}><Textarea id={`a-${t.key}`} name="acceptance" rows={3} defaultValue={(t.acceptance as string[]).join('\n')} /></Field></ActionForm>
                  <div className="mt-2 flex gap-2"><ActionForm action={removeTaskAction.bind(null, ws, build.id, t.key, false)} submit="Remove task" variant="danger" size="sm">{null}</ActionForm><ActionForm action={removeTaskAction.bind(null, ws, build.id, t.key, true)} submit="Remove with dependents" variant="ghost" size="sm">{null}</ActionForm></div>
                </details>)}</td>
              <td className="text-[13px]">{t.owner_agent}</td><td className="font-mono text-[12px] text-ink-2">{(t.blocked_by as string[]).map((i) => byId.get(i)).filter(Boolean).join(', ') || 'none'}</td>
              <td><span className="flex flex-wrap gap-1">{(t.requirement_refs as string[]).slice(0, 6).map((r) => <ReqChip key={r} ws={ws} proj={proj} refId={r} />)}{(t.requirement_refs as string[]).length > 6 && <span className="text-[12px] text-muted">+{(t.requirement_refs as string[]).length - 6}</span>}</span></td>
              <td className="tnum text-[13px]">{(t.estimate_tokens as number).toLocaleString('en')} tok</td><td><StatusBadge status={t.status} />{t.carried && <span className="ml-1 text-[12px] text-muted">carried</span>}</td></tr>
          ))}
        </Table>
      </Card>
    </div>
  )
}
