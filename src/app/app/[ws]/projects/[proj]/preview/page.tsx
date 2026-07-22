import type { Metadata } from 'next'
import { Card, Empty } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { StatusBadge } from '@/components/ui/status'
import { requireTenant } from '@/lib/server/session'
import { getProject } from '@/modules/projects'
import { q } from '@/lib/db'
import { listPreviews } from '@/modules/previews'
import { previewAction, shareAction, stopPreviewAction } from '../../actions'
import { timeAgo } from '@/lib/utils'

export const metadata: Metadata = { title: 'Preview' }
export const dynamic = 'force-dynamic'

export default async function PreviewTab({ params }: { params: Promise<{ ws: string; proj: string }> }) {
  const { ws, proj } = await params
  const { tenant } = await requireTenant(ws, `projects/${proj}/preview`)
  const project = await getProject(tenant, proj)
  const build = await q.one(`SELECT id, number FROM builds WHERE project_id=$1 AND status='succeeded' ORDER BY created_at DESC LIMIT 1`, [project.id])
  const previews = (await listPreviews(tenant.workspace.id)).filter((x: any) => x.project_slug === project.slug)
  const live = previews.find((x: any) => x.status === 'running')
  return (
    <div className="grid gap-5">
      <p role="note" className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">Previews run machine-generated code. They are served from their own origin, only with a signed link, and expire. In this build the sandbox is a local temp directory, so treat previews as untrusted.</p>
      {!build ? <Empty title="Nothing to preview yet">A preview needs a build whose verification passed.</Empty> : (
        <Card title={`Build #${build.number} passed verification`}>
          {tenant.can('start_build') ? <ActionForm action={previewAction.bind(null, ws, proj, build.id)} submit={live ? 'Start another preview' : 'Start preview'} size="sm">{null}</ActionForm> : <p className="text-sm text-ink-2">Your role ({tenant.role}) can look at previews but not start them.</p>}
        </Card>
      )}
      {previews.length > 0 && (
        <Card title="Previews">
          <ul className="divide-y divide-line">{previews.map((v: any) => (
            <li key={v.id} className="grid gap-2 py-3 text-sm"><div className="flex flex-wrap items-center gap-3"><span className="font-mono text-[12.5px]">{v.id}</span><StatusBadge status={v.status} /><span className="text-muted">build #{v.number}, expires {timeAgo(v.expires_at).replace('ago', 'ago')}</span></div>
              {v.status === 'running' && <div className="flex flex-wrap gap-3"><ActionForm action={shareAction.bind(null, ws, v.id)} submit="Create share link" variant="secondary" size="sm" show="secret">{null}</ActionForm><ActionForm action={stopPreviewAction.bind(null, ws, v.id)} submit="Stop" variant="ghost" size="sm">{null}</ActionForm></div>}</li>
          ))}</ul>
        </Card>
      )}
    </div>
  )
}
