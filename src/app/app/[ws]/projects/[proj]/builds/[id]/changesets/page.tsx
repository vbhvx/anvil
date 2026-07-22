import type { Metadata } from 'next'
import Link from 'next/link'
import { Empty, Table } from '@/components/app/shell'
import { StatusBadge } from '@/components/ui/status'
import { requireTenant } from '@/lib/server/session'
import { getBuild, listChangeSets } from '@/modules/builds'

export const metadata: Metadata = { title: 'Change sets' }
export const dynamic = 'force-dynamic'

export default async function ChangeSets({ params }: { params: Promise<{ ws: string; proj: string; id: string }> }) {
  const { ws, proj, id } = await params
  const { tenant } = await requireTenant(ws, 'builds')
  const b = await getBuild(tenant, id)
  const rows = await listChangeSets(b.id)
  if (!rows.length) return <Empty title="No change sets yet">Each task proposes one against the current main; a reviewer agent checks it before it merges.</Empty>
  return (
    <Table head={['Change set', 'Task', 'Round', 'Files', 'Lines', 'Review', 'State']} caption="Change sets">
      {rows.map((c: any) => <tr key={c.id}><td><Link href={`/app/${ws}/projects/${proj}/builds/${b.id}/changesets/${c.id}`} className="font-medium text-accent hover:underline">{c.summary.slice(0, 60) || c.id}</Link></td><td className="font-mono text-[12.5px]">{c.task_key}</td><td className="tnum">{c.round}</td><td className="tnum">{c.files_changed}</td><td className="tnum text-[13px]"><span className="text-ok">+{c.additions}</span> <span className="text-bad">-{c.deletions}</span></td><td>{c.verdict ? <StatusBadge status={c.verdict} /> : <span className="text-muted">none</span>}</td><td><StatusBadge status={c.status} /></td></tr>)}
    </Table>
  )
}
