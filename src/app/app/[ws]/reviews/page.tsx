import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, Empty, PageHeader } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Textarea } from '@/components/ui/field'
import { StatusBadge } from '@/components/ui/status'
import { requireTenant } from '@/lib/server/session'
import { reviewQueue } from '@/modules/reviews'
import { exportDecisionAction } from '../projects/actions'
import { timeAgo } from '@/lib/utils'

export const metadata: Metadata = { title: 'Reviews' }
export const dynamic = 'force-dynamic'

export default async function Reviews({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { tenant } = await requireTenant(ws, 'reviews')
  const { changeSets, exports } = await reviewQueue(tenant.workspace.id)
  const can = tenant.can('approve')
  return (
    <>
      <PageHeader title="Reviews" sub="Change sets the agents could not settle after three rounds, and exports waiting for approval." />
      {!can && <p className="mb-4 rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink-2">Your role ({tenant.role}) can see the queue; reviewers, admins and owners decide.</p>}
      {changeSets.length + exports.length === 0 ? <Empty title="Nothing is waiting">Agent reviewers approve most change sets on their own. Escalations and export requests show up here, and in the sidebar badge.</Empty> : (
        <div className="grid gap-6">
          {changeSets.length > 0 && (
            <Card title="Change sets"><ul className="divide-y divide-line">{changeSets.map((c: any) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"><span><Link href={`/app/${ws}/projects/${c.project_slug}/builds/${c.build_id}/changesets/${c.id}`} className="font-medium text-accent hover:underline">{c.task_title}</Link><span className="block text-[13px] text-muted">{c.project_name} build #{c.number}, round {c.round}, {c.files_changed} files, <span className="text-ok">+{c.additions}</span> <span className="text-bad">-{c.deletions}</span> · {timeAgo(c.created_at)}</span></span><StatusBadge status="in_review" /></li>
            ))}</ul></Card>
          )}
          {exports.length > 0 && (
            <Card title="Exports"><ul className="divide-y divide-line">{exports.map((e: any) => (
              <li key={e.id} className="grid gap-2 py-3 text-sm"><span><span className="font-medium">{e.project_name} build #{e.number}</span> as {e.kind}{e.kind === 'github' ? ` to ${e.target.repo}` : ''}<span className="block text-[13px] text-muted">Requested by {e.requested_name ?? 'someone'} · {timeAgo(e.created_at)}. The code is machine-generated and unreviewed.</span></span>
                {can && (<div className="flex flex-wrap gap-3"><ActionForm action={exportDecisionAction.bind(null, ws, e.id, 'approve')} submit="Approve export" size="sm" className="grid gap-2"><Field label="Comment (optional)" htmlFor={`c-${e.id}`}><Textarea id={`c-${e.id}`} name="comment" rows={1} /></Field></ActionForm><ActionForm action={exportDecisionAction.bind(null, ws, e.id, 'reject')} submit="Reject" variant="secondary" size="sm">{null}</ActionForm></div>)}</li>
            ))}</ul></Card>
          )}
        </div>
      )}
    </>
  )
}
