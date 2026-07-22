import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Textarea } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { isDomainError } from '@/lib/errors'
import { getThread } from '@/modules/inbox'
import { timeAgo } from '@/lib/utils'
import { replyAction, statusAction } from '../actions'

export const metadata: Metadata = { title: 'Conversation' }
export const dynamic = 'force-dynamic'

export default async function Thread({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws, id } = await params
  const { user, tenant } = await requireTenant(ws, `inbox/${id}`)
  const t = await getThread(user.id, tenant.workspace.id, id).catch((e) => { if (isDomainError(e)) notFound(); throw e })
  return (
    <>
      <PageHeader title={t.subject} sub={<Link href={`/app/${ws}/inbox`} className="text-accent underline">All conversations</Link>}>
        <span className="text-sm text-ink-2">{t.status}</span>
        <ActionForm action={statusAction.bind(null, ws, id, t.status === 'open' ? 'closed' : 'open')} submit={t.status === 'open' ? 'Close' : 'Reopen'} variant="secondary" size="sm">{null}</ActionForm>
      </PageHeader>
      <ol className="grid max-w-2xl gap-3" aria-label="Messages">
        {t.messages.map((m: any) => <li key={m.id} className={`rounded-xl border border-line p-4 ${m.author === 'user' ? 'bg-surface' : 'bg-surface-2'}`}><p className="text-[13px] text-muted">{m.author === 'user' ? 'You' : 'Support (automatic)'} · {timeAgo(m.created_at)}</p><p className="mt-1 whitespace-pre-wrap text-sm">{m.body}</p></li>)}
      </ol>
      {t.status === 'open' ? (
        <ActionForm action={replyAction.bind(null, ws, id)} submit="Reply" resetOnSuccess className="mt-6 grid max-w-2xl gap-3"><Field label="Reply" htmlFor="body"><Textarea id="body" name="body" rows={4} required /></Field></ActionForm>
      ) : <p className="mt-6 text-ink-2">This conversation is closed. Reopen it to reply.</p>}
    </>
  )
}
