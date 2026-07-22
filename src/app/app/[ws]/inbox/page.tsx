import type { Metadata } from 'next'
import Link from 'next/link'
import { PageHeader } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input, Textarea } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { listThreads } from '@/modules/inbox'
import { timeAgo } from '@/lib/utils'
import { newThreadAction } from './actions'

export const metadata: Metadata = { title: 'Inbox' }
export const dynamic = 'force-dynamic'

export default async function Inbox({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { user, tenant } = await requireTenant(ws, 'inbox')
  const threads = await listThreads(user.id, tenant.workspace.id)
  return (
    <>
      <PageHeader title="Inbox" sub="Support conversations. Support is simulated: threads are saved, nobody replies." />
      <div className="grid gap-8 lg:grid-cols-[1fr_1fr]">
        <section aria-labelledby="threads">
          <h2 id="threads" className="text-lg font-semibold">Conversations</h2>
          {threads.length === 0 ? <p className="mt-2 text-ink-2">None yet.</p> : (
            <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-surface">
              {threads.map((t: any) => <li key={t.id}><Link href={`/app/${ws}/inbox/${t.id}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-surface-2"><span className="font-medium">{t.subject}</span><span className="flex items-center gap-3 text-[13px] text-muted"><span className={t.status === 'open' ? 'text-ok' : ''}>{t.status}</span>{timeAgo(t.updated_at)}</span></Link></li>)}
            </ul>
          )}
        </section>
        <section aria-labelledby="new">
          <h2 id="new" className="text-lg font-semibold">New message</h2>
          <ActionForm action={newThreadAction.bind(null, ws)} submit="Send" resetOnSuccess className="mt-3 grid gap-4">
            <Field label="Subject" htmlFor="subject"><Input id="subject" name="subject" required /></Field>
            <Field label="Message" htmlFor="body"><Textarea id="body" name="body" rows={5} required /></Field>
          </ActionForm>
        </section>
      </div>
    </>
  )
}
