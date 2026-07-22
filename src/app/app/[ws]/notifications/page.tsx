import type { Metadata } from 'next'
import Link from 'next/link'
import { PageHeader } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { requireTenant } from '@/lib/server/session'
import { listNotifications } from '@/modules/notifications'
import { timeAgo } from '@/lib/utils'
import { markAllReadAction } from './actions'

export const metadata: Metadata = { title: 'Notifications' }
export const dynamic = 'force-dynamic'

export default async function Notifications({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { user } = await requireTenant(ws, 'notifications')
  const items = await listNotifications(user.id)
  const unread = items.filter((i: any) => !i.read_at).length
  return (
    <>
      <PageHeader title="Notifications" sub="Review requests, plans ready for approval, finished builds and failed verifications, for the alerts you turned on in your preferences.">{unread > 0 && <ActionForm action={markAllReadAction} submit="Mark all read" variant="secondary" size="sm">{null}</ActionForm>}</PageHeader>
      {items.length === 0 ? <p className="text-ink-2">Nothing yet. Alerts appear here when a build needs you or finishes.</p> : (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
          {items.map((n: any) => (
            <li key={n.id} className={`px-4 py-3 ${n.read_at ? '' : 'bg-accent-soft/40'}`}>
              <div className="flex flex-wrap items-baseline gap-x-3"><span className="font-medium">{n.link ? <Link href={n.link} className="hover:underline">{n.title}</Link> : n.title}</span>{!n.read_at && <span className="rounded bg-accent px-1.5 text-[11px] font-semibold text-accent-ink">new</span>}<time className="ml-auto text-[13px] text-muted">{timeAgo(n.created_at)}</time></div>
              {n.body && <p className="text-sm text-ink-2">{n.body}</p>}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
