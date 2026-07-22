import type { Metadata } from 'next'
import { Card, Table } from '@/components/app/shell'
import { StatusBadge } from '@/components/ui/status'
import { TaskGraph } from '@/components/task-graph'
import { requireTenant } from '@/lib/server/session'
import { getBuild, listTasks } from '@/modules/builds'
import { ReqChip } from '../../../spec/requirements'

export const metadata: Metadata = { title: 'Build tasks' }
export const dynamic = 'force-dynamic'

export default async function Tasks({ params }: { params: Promise<{ ws: string; proj: string; id: string }> }) {
  const { ws, proj, id } = await params
  const { tenant } = await requireTenant(ws, 'builds')
  const b = await getBuild(tenant, id)
  const tasks = await listTasks(b.id)
  const byId = new Map(tasks.map((t) => [t.id as string, t.key as string]))
  return (
    <div className="grid gap-5">
      <Card title="Task graph"><TaskGraph label={`Build ${b.number} tasks`} nodes={tasks.map((t) => ({ key: t.key, title: t.title, status: t.status, deps: (t.blocked_by as string[]).map((i) => byId.get(i)!).filter(Boolean) }))} /></Card>
      <Table head={['Task', 'Agent', 'Attempts and rounds', 'Covers', 'State']} caption="Tasks, as a list">
        {tasks.map((t: any) => <tr key={t.id}><td><span className="font-mono text-[13px]">{t.key}</span><span className="block text-[13px] text-ink-2">{t.title}</span>{t.failure && t.failure !== 'escalated' && <span className="block text-[13px] text-bad">{t.failure}</span>}</td><td className="text-[13px]">{t.owner_agent}</td><td className="tnum text-[13px]">attempt {t.attempt}, round {t.round}</td><td><span className="flex flex-wrap gap-1">{(t.requirement_refs as string[]).slice(0, 5).map((r) => <ReqChip key={r} ws={ws} proj={proj} refId={r} />)}</span></td><td><StatusBadge status={t.failure === 'escalated' ? 'in_review' : t.status} /></td></tr>)}
      </Table>
    </div>
  )
}
