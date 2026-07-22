import { notFound } from 'next/navigation'
import { devMailEnabled, listDevMail } from '@/modules/mail'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Development outbox' }

export default async function DevMail({ searchParams }: { searchParams: Promise<{ to?: string }> }) {
  if (!devMailEnabled()) notFound()
  const { to } = await searchParams
  const mails = await listDevMail(50, to)
  return (
    <main id="main" className="mx-auto max-w-3xl px-4 py-10">
      <h1 className="text-2xl font-semibold">Development outbox</h1>
      <p className="mt-2 text-ink-2">Anvil never sends real email. Every message lands here{to ? <> (filtered to {to})</> : null}.</p>
      <ul className="mt-6 grid gap-4">
        {mails.length === 0 && <li className="text-muted">Nothing yet.</li>}
        {mails.map((m) => (
          <li key={m.id} className="rounded-xl border border-line bg-surface p-4">
            <p className="text-[13px] text-muted">To {m.to_email} · {new Date(m.created_at).toLocaleString()}</p>
            <h2 className="mt-1 font-semibold">{m.subject}</h2>
            <pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-ink-2">{m.body_text}</pre>
            {m.link && <a href={m.link} className="mt-2 inline-block text-sm font-medium text-accent underline">Open link</a>}
          </li>
        ))}
      </ul>
    </main>
  )
}
