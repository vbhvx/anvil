import type { Metadata } from 'next'
import Link from 'next/link'
import { Empty, Table } from '@/components/app/shell'
import { StatusBadge } from '@/components/ui/status'
import { LinkButton } from '@/components/ui/button'
import { requireTenant } from '@/lib/server/session'
import { getProject } from '@/modules/projects'
import { listBuilds } from '@/modules/builds'
import { timeAgo } from '@/lib/utils'

export const metadata: Metadata = { title: 'Builds' }
export const dynamic = 'force-dynamic'

export default async function ProjectBuilds({ params }: { params: Promise<{ ws: string; proj: string }> }) {
  const { ws, proj } = await params
  const { tenant } = await requireTenant(ws, `projects/${proj}/builds`)
  const project = await getProject(tenant, proj)
  const rows = await listBuilds(tenant.workspace.id, { projectId: project.id })
  if (!rows.length) return <Empty title="No builds yet"><p>Approve the requirements on the Spec tab, then start a build there.</p><div className="mt-3"><LinkButton href={`/app/${ws}/projects/${proj}/spec`} size="sm">Open the spec</LinkButton></div></Empty>
  return (
    <Table head={['Build', 'Status', 'Tasks', 'Tokens', 'Started']} caption="Builds of this project">
      {rows.map((b: any) => <tr key={b.id}><td><Link href={`/app/${ws}/projects/${proj}/builds/${b.id}/timeline`} className="font-medium text-accent hover:underline">#{b.number}</Link></td><td><StatusBadge status={b.status} /></td><td className="tnum">{b.tasks_done} of {b.tasks}</td><td className="tnum text-ink-2">{Number(b.spent_tokens).toLocaleString('en')}</td><td className="text-[13px] text-muted">{timeAgo(b.created_at)}</td></tr>)}
    </Table>
  )
}
