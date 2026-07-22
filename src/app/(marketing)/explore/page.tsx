import type { Metadata } from 'next'
import Link from 'next/link'
import { TaskGraph } from '@/components/task-graph'
import { StatusBadge } from '@/components/ui/status'
import { SAMPLES } from '@/lib/samples'

export const metadata: Metadata = { title: 'Explore' }

export default function Explore() {
  return (
    <>
      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <h1 className="rise text-4xl font-semibold sm:text-5xl">Explore finished builds</h1>
        <p className="rise rise-1 mt-4 max-w-2xl text-lg text-ink-2">Three specs, each with its requirements, task graph, build log and verification report. Read-only, no account needed. The requirements and the plan come from the same code the product runs; the log and report are recorded from a mock-model build.</p>
        <div className="mt-10 grid gap-6 lg:grid-cols-3">
          {SAMPLES.map((s) => (
            <article key={s.slug} className="flex flex-col rounded-2xl border border-line bg-surface p-5">
              <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">{s.name}</h2><StatusBadge status="succeeded" /></div>
              <p className="mt-1 text-sm text-ink-2">{s.summary}</p>
              <blockquote className="mt-3 rounded-lg bg-bg p-3 text-sm text-ink-2">{s.spec}</blockquote>
              <div className="mt-4"><TaskGraph nodes={s.tasks.map((t) => ({ key: t.key, title: t.title, status: 'done', deps: t.dependsOn }))} label={`${s.name} task graph`} /></div>
              <p className="mt-3 text-[13px] text-muted">{s.requirements.length} requirements, {s.tasks.length} tasks, {s.report.tests} tests</p>
              <div className="mt-auto pt-4"><Link href={`/explore/${s.slug}`} className="font-medium text-accent underline">Open this build</Link></div>
            </article>
          ))}
        </div>
      </section>
    </>
  )
}
