import type { Metadata } from 'next'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { searchHelp } from '@/modules/help'
import { ticketAction } from './actions'

export const metadata: Metadata = { title: 'Help and support' }
export const dynamic = 'force-dynamic'

export default async function Support({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ q?: string }> }) {
  const { ws } = await params
  const { q } = await searchParams
  await requireTenant(ws, 'settings/support')
  const articles = searchHelp(q ?? '')
  return (
    <div className="grid gap-10 lg:grid-cols-[1.2fr_1fr]">
      <section aria-labelledby="help"><h2 id="help" className="text-lg font-semibold">Help articles</h2>
        <form method="get" role="search" className="mt-3 flex gap-2"><label className="sr-only" htmlFor="q">Search help</label><input id="q" name="q" defaultValue={q ?? ''} placeholder="Search, for example retry" className="h-10 flex-1 rounded-lg border border-line-strong bg-surface px-3 text-sm" /><button className="h-10 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium hover:bg-surface-2">Search</button></form>
        <p className="mt-2 text-[13px] text-muted" role="status">{articles.length} article{articles.length === 1 ? '' : 's'}{q ? ` for "${q}"` : ''}</p>
        <div className="mt-3 grid gap-2">
          {articles.map((a) => <details key={a.slug} className="rounded-xl border border-line bg-surface px-4 py-3"><summary className="cursor-pointer font-medium">{a.title}</summary><div className="mt-2 grid gap-2 text-sm text-ink-2">{a.body.map((p, i) => <p key={i}>{p}</p>)}</div></details>)}
          {articles.length === 0 && <p className="text-ink-2">Nothing matches. Send us a ticket instead.</p>}
        </div>
      </section>
      <section aria-labelledby="ticket"><h2 id="ticket" className="text-lg font-semibold">Contact support</h2>
        <p className="mt-1 text-sm text-ink-2">Creates a conversation in your Inbox. Support is simulated; the thread is saved.</p>
        <ActionForm action={ticketAction.bind(null, ws)} submit="Send" className="mt-3 grid gap-4">
          <Field label="Type" htmlFor="kind"><Select id="kind" name="kind"><option value="ticket">Support ticket</option><option value="chat">Chat request</option></Select></Field>
          <Field label="Subject" htmlFor="subject"><Input id="subject" name="subject" required /></Field>
          <Field label="What happened?" htmlFor="body"><Textarea id="body" name="body" rows={5} required /></Field>
        </ActionForm>
      </section>
    </div>
  )
}
