import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { TaskGraph } from '@/components/task-graph'
import { LinkButton } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status'
import { SAMPLES, sampleBySlug } from '@/lib/samples'

export function generateStaticParams() { return SAMPLES.map((s) => ({ sample: s.slug })) }
export async function generateMetadata({ params }: { params: Promise<{ sample: string }> }): Promise<Metadata> { const s = sampleBySlug((await params).sample); return { title: s ? `${s.name} (sample build)` : 'Sample' } }

const KIND: Record<string, string> = { story: 'User stories', constraint: 'Constraints', nfr: 'Non-functional requirements', non_goal: 'Non-goals' }

export default async function Sample({ params }: { params: Promise<{ sample: string }> }) {
  const s = sampleBySlug((await params).sample)
  if (!s) notFound()
  return (
    <>
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
        <p className="text-sm"><Link href="/explore" className="text-accent underline">Explore</Link> / {s.name}</p>
        <h1 className="mt-3 text-4xl font-semibold">{s.name}</h1>
        <p role="note" className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink-2">A recorded sample, read-only. Everything generated here is labelled machine-generated and was produced by a deterministic mock model.</p>
        <blockquote className="mt-4 rounded-lg border-l-4 border-line-strong bg-surface px-4 py-3 text-ink-2">{s.spec}</blockquote>

        <section className="mt-10" aria-labelledby="req"><h2 id="req" className="text-2xl font-semibold">Requirements, version 1</h2>
          {(['story', 'constraint', 'nfr', 'non_goal'] as const).map((k) => { const g = s.requirements.filter((r) => r.kind === k); return g.length ? (
            <div key={k} className="mt-5"><h3 className="text-sm font-semibold text-ink-2">{KIND[k]}</h3><ul className="mt-2 grid gap-2">{g.map((r) => <li key={r.ref} className="rounded-xl border border-line bg-surface p-3 text-sm"><span className="mr-2 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[12px]">{r.ref}</span>{r.statement}{r.acceptance.length > 0 && <ul className="mt-2 list-disc pl-6 text-[13px] text-ink-2">{r.acceptance.map((a, i) => <li key={i}>{a.text}</li>)}</ul>}</li>)}</ul></div>) : null })}
        </section>

        <section className="mt-12" aria-labelledby="plan"><h2 id="plan" className="text-2xl font-semibold">Architecture decisions and task graph</h2>
          <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">{s.decisions.map((d) => <div key={d.key} className="rounded-xl border border-line bg-surface p-3"><dt className="font-mono text-[13px]">{d.key} = {d.value}</dt><dd className="mt-1 text-[13px] text-ink-2">{d.rationale}</dd></div>)}</dl>
          <div className="mt-6 rounded-2xl border border-line bg-surface p-4"><TaskGraph nodes={s.tasks.map((t) => ({ key: t.key, title: t.title, status: 'done', deps: t.dependsOn }))} animate label={`${s.name} task graph`} /></div>
          <ol className="mt-4 grid gap-1 text-sm text-ink-2">{s.tasks.map((t) => <li key={t.key}><span className="font-mono text-[12.5px] text-ink">{t.key}</span> by {t.ownerAgent}{t.dependsOn.length ? `, after ${t.dependsOn.join(', ')}` : ''}</li>)}</ol>
        </section>

        <section className="mt-12" aria-labelledby="log"><h2 id="log" className="text-2xl font-semibold">Build log</h2>
          <ol role="log" aria-label="Build log" className="mt-4 grid max-h-[28rem] overflow-auto rounded-xl border border-line bg-surface">{s.log.map((l) => <li key={l.seq} className="flex gap-3 border-b border-line px-3 py-1.5 text-sm last:border-0"><span className="w-8 text-right font-mono text-[12px] text-muted tnum">{l.seq}</span><span className="font-medium">{l.type}</span><span className="min-w-0 text-ink-2">{l.text}</span></li>)}</ol>
        </section>

        <section className="mt-12" aria-labelledby="rep"><h2 id="rep" className="text-2xl font-semibold">Verification report</h2>
          <p className="mt-2 text-ink-2">Succeeded after {s.report.repairCycles} repair cycle and {s.report.reviewRevisions} review revision. {s.report.tests} tests, requirement coverage {s.report.coverage}, about {s.report.tokens.toLocaleString('en')} mock tokens.</p>
          <div className="mt-4 overflow-x-auto rounded-xl border border-line"><table className="w-full min-w-[420px] text-left text-sm"><caption className="sr-only">Checks</caption><thead className="border-b border-line bg-surface-2"><tr><th className="px-3 py-2 font-medium">Check</th><th className="px-3 py-2 font-medium">Result</th><th className="px-3 py-2 font-medium">Time</th></tr></thead><tbody>{s.report.checks.map((c) => <tr key={c.name} className="border-b border-line last:border-0"><td className="px-3 py-2 font-mono text-[13px]">{c.name}</td><td className="px-3 py-2"><StatusBadge status="passed" /></td><td className="px-3 py-2 tnum text-ink-2">{c.ms} ms</td></tr>)}</tbody></table></div>
          <div className="mt-6 flex flex-wrap gap-3"><LinkButton href={`/signup?sample=${s.slug}`}>Build this spec yourself</LinkButton><LinkButton href="/login" variant="secondary">Log in</LinkButton></div>
        </section>
      </div>
    </>
  )
}
