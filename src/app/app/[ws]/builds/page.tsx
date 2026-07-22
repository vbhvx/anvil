import type { Metadata } from 'next'
import Link from 'next/link'
import { Empty, PageHeader, Table } from '@/components/app/shell'
import { StatusBadge } from '@/components/ui/status'
import { requireTenant } from '@/lib/server/session'
import { listBuilds } from '@/modules/builds'
import { timeAgo } from '@/lib/utils'

export const metadata: Metadata = { title: 'Builds' }
export const dynamic = 'force-dynamic'

export default async function Builds({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { tenant } = await requireTenant(ws, 'builds')
  const rows = await listBuilds(tenant.workspace.id)
  return (
    <>
      <PageHeader title="Builds" sub="Every build in this workspace. Start one from a project's Spec tab, once its requirements are approved." />
      {rows.length === 0 ? <Empty title="No builds yet"><Link href={`/app/${ws}/projects`} className="text-accent underline">Open a project</Link> to start one.</Empty> : (
        <Table head={['Project', 'Build', 'Status', 'Tasks', 'Tokens', 'Started']} caption="Builds">
          {rows.map((b: any) => <tr key={b.id}><td>{b.project_name}</td><td><Link href={`/app/${ws}/projects/${b.project_slug}/builds/${b.id}/timeline`} className="font-medium text-accent hover:underline">#{b.number}</Link></td><td><StatusBadge status={b.status} /></td><td className="tnum">{b.tasks_done} of {b.tasks}</td><td className="tnum text-ink-2">{Number(b.spent_tokens).toLocaleString('en')}</td><td className="text-[13px] text-muted">{timeAgo(b.created_at)}</td></tr>)}
        </Table>
      )}
    </>
  )
}
