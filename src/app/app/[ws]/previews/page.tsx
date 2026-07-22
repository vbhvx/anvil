import type { Metadata } from 'next'
import Link from 'next/link'
import { Empty, PageHeader, Table } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { StatusBadge } from '@/components/ui/status'
import { requireTenant } from '@/lib/server/session'
import { listPreviews } from '@/modules/previews'
import { shareAction, stopPreviewAction } from '../projects/actions'

export const metadata: Metadata = { title: 'Previews' }
export const dynamic = 'force-dynamic'

export default async function Previews({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { tenant } = await requireTenant(ws, 'previews')
  const rows = await listPreviews(tenant.workspace.id)
  return (
    <>
      <PageHeader title="Previews" sub="Running sandbox previews and their expiring share links. Each preview has its own origin and a banner that says the code is machine-generated." />
      {rows.length === 0 ? <Empty title="No previews">Start one from a project's Preview tab after a build passes verification.</Empty> : (
        <Table head={['Preview', 'Project', 'Status', 'Expires', '']} caption="Previews">
          {rows.map((v: any) => <tr key={v.id} className="align-top"><td className="font-mono text-[12.5px]">{v.id}</td><td><Link href={`/app/${ws}/projects/${v.project_slug}/preview`} className="text-accent hover:underline">{v.project_name}</Link> <span className="text-muted">#{v.number}</span></td><td><StatusBadge status={v.status} /></td><td className="text-[13px] text-ink-2">{new Date(v.expires_at).toLocaleString()}</td>
            <td>{v.status === 'running' && tenant.can('start_build') && <div className="flex flex-wrap gap-2"><ActionForm action={shareAction.bind(null, ws, v.id)} submit="Share link" variant="secondary" size="sm" show="secret">{null}</ActionForm><ActionForm action={stopPreviewAction.bind(null, ws, v.id)} submit="Stop" variant="ghost" size="sm">{null}</ActionForm></div>}</td></tr>)}
        </Table>
      )}
    </>
  )
}
