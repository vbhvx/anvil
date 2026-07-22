import type { Metadata } from 'next'
import Link from 'next/link'
import { DiffView } from '@/components/diff-view'
import { TaskGraph } from '@/components/task-graph'
import { LinkButton } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status'
import { PLANS, compact, money } from '@/lib/plans'
import { SAMPLES, sampleDiff } from '@/lib/samples'

export const metadata: Metadata = { title: 'Anvil: a spec in, a verified app out' }

export default function Landing() {
  const s = SAMPLES[0]!
  const diff = sampleDiff()
  const nodes = s.tasks.map((t) => ({ key: t.key, title: t.title, status: 'done', deps: t.dependsOn }))
  const reqs = s.requirements.filter((r) => r.kind === 'story' || r.kind === 'constraint').slice(0, 4)
  return (
    <>
      <section className="mx-auto grid max-w-6xl gap-10 px-4 pb-16 pt-12 sm:px-6 lg:grid-cols-[0.85fr_1.15fr] lg:items-center lg:pt-20">
        <div>
          <h1 className="rise text-4xl font-semibold leading-[1.05] sm:text-6xl">Write the spec. Get an app that was built, reviewed and run.</h1>
          <p className="rise rise-1 mt-5 max-w-lg text-lg text-ink-2">Anvil splits a spec into tasks, lets agents write each one, has other agents review every change, then installs, builds, tests and starts the result in a sandbox. If it does not boot, you get a report that says why.</p>
          <div className="rise rise-2 mt-8 flex flex-wrap gap-3"><LinkButton href="/signup" size="lg">Sign up</LinkButton><LinkButton href="/login" size="lg" variant="secondary">Log in</LinkButton></div>
          <p className="rise rise-3 mt-4 text-sm text-muted">Free plan: {PLANS.free.buildsPerMonth} builds a month. <Link href="/explore" className="underline">Open a finished build</Link> without signing up.</p>
        </div>
        <div className="rise rise-2 grid gap-4 rounded-2xl border border-line bg-surface p-4 shadow-lift sm:p-5">
          <div className="flex items-center justify-between gap-3"><p className="text-sm font-medium">{s.name}: task graph</p><StatusBadge status="succeeded" /></div>
          <TaskGraph nodes={nodes} animate label="Invoice tracker task graph" />
          <div><p className="mb-2 text-sm font-medium">Review: <span className="font-mono text-[12.5px]">entity-client</span>, round 2</p><DiffView diffs={[{ path: diff.path, op: 'modify', lines: diff.lines, skipped: true }]} idPrefix="hero-" /></div>
          <p className="text-[13px] text-muted">A recorded sample from the mock model. The reviewer asked for the debug line to go; the second round removed it.</p>
        </div>
      </section>

      <section className="border-t border-line">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 py-16 sm:px-6 lg:grid-cols-[1fr_1.1fr]">
          <div>
            <h2 className="text-3xl font-semibold">It asks before it builds</h2>
            <p className="mt-4 text-ink-2">An intake agent reads the spec and asks up to eight questions: how people sign in, where data lives, which currency. Your answers and the spec become requirements: user stories, constraints, non-functional requirements and non-goals, each with acceptance criteria you can check. You approve version 1 before any code exists.</p>
            <p className="mt-3 text-ink-2">Change a requirement later and Anvil finds the tasks that trace to it and rebuilds only those.</p>
          </div>
          <ul className="grid gap-3">{reqs.map((r) => <li key={r.ref} className="rounded-xl border border-line bg-surface p-3 text-sm"><span className="mr-2 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[12px]">{r.ref}</span>{r.statement}{r.acceptance[0] && <p className="mt-1.5 text-[13px] text-ink-2">Accepted when: {r.acceptance[0].text}</p>}</li>)}</ul>
        </div>
      </section>

      <section className="border-t border-line bg-surface-2">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <h2 className="max-w-2xl text-3xl font-semibold">A plan you can edit before it runs</h2>
          <p className="mt-4 max-w-2xl text-ink-2">The planner returns a graph of {s.tasks.length} tasks for this spec, each with an owner agent, the requirements it covers, the paths it may write and what counts as done. A validator rejects cycles and uncovered requirements. Remove a task, edit its checks, then approve. Independent tasks run in parallel.</p>
          <div className="mt-8 overflow-x-auto rounded-2xl border border-line bg-surface">
            <table className="w-full min-w-[640px] text-left text-sm"><caption className="sr-only">Planned tasks</caption><thead className="border-b border-line bg-surface-2"><tr><th className="px-3 py-2 font-medium">Task</th><th className="px-3 py-2 font-medium">Agent</th><th className="px-3 py-2 font-medium">Waits for</th><th className="px-3 py-2 font-medium">May write</th></tr></thead>
              <tbody>{s.tasks.slice(0, 6).map((t) => <tr key={t.key} className="border-b border-line last:border-0"><td className="px-3 py-2"><span className="font-mono text-[12.5px]">{t.key}</span><span className="block text-[13px] text-ink-2">{t.title}</span></td><td className="px-3 py-2 text-[13px]">{t.ownerAgent}</td><td className="px-3 py-2 font-mono text-[12px] text-ink-2">{t.dependsOn.join(', ') || 'none'}</td><td className="px-3 py-2 font-mono text-[12px] text-ink-2">{t.allowedPaths.slice(0, 2).join(', ')}</td></tr>)}</tbody></table>
          </div>
        </div>
      </section>

      <section className="border-t border-line">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 py-16 sm:px-6 lg:grid-cols-2">
          <div><h2 className="text-3xl font-semibold">Every change is reviewed by a different agent</h2>
            <p className="mt-4 text-ink-2">An implementer writes a change set against the latest main. A reviewer with its own prompt checks it against the task, the requirements, the architecture decisions and a security checklist. Up to three rounds, then a person decides.</p>
            <p className="mt-3 text-ink-2">A change set merges only when the verdict is approve and its base is not stale. If two tasks touch the same line, a merge task resolves it and that resolution is reviewed too.</p></div>
          <ol className="grid content-start gap-3 text-sm">{s.log.filter((l) => /review|merge|changeset/.test(l.type)).slice(0, 6).map((l) => <li key={l.seq} className="flex gap-3 rounded-xl border border-line bg-surface px-3 py-2"><span className="w-6 text-right font-mono text-[12px] text-muted tnum">{l.seq}</span><span><span className="font-medium">{l.type}</span><span className="block text-[13px] text-ink-2">{l.text}</span></span></li>)}</ol>
        </div>
      </section>

      <section className="border-t border-line bg-surface-2">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <h2 className="max-w-2xl text-3xl font-semibold">Success means it ran</h2>
          <p className="mt-4 max-w-2xl text-ink-2">After assembly, the repository is installed, type-checked, linted, scanned, built, tested and started inside a sandbox, and the app is smoke-tested with requests derived from your acceptance criteria. Only a full pass counts as succeeded. Anything else is partial, with the output of every check.</p>
          <div className="mt-8 grid gap-4 sm:grid-cols-4">{s.report.checks.map((c) => <div key={c.name} className="rounded-xl border border-line bg-surface p-3"><p className="font-mono text-[13px]">{c.name}</p><p className="mt-1 text-sm"><StatusBadge status="passed" /></p><p className="mt-1 text-[12px] text-muted tnum">{c.ms} ms</p></div>)}</div>
          <p className="mt-4 text-[13px] text-muted">From the sample build: {s.report.tests} tests, one repair cycle for a missing environment variable, requirements covered {s.report.coverage}.</p>
        </div>
      </section>

      <section className="border-t border-line">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 py-16 sm:px-6 lg:grid-cols-3">
          <div><h3 className="text-xl font-semibold">Stay in control</h3><p className="mt-3 text-ink-2">Pause a build, change the storage decision from a file to memory, and the tasks that depend on it are regenerated. Cancel and the sandbox is killed. Every approval and export lands in the audit log.</p></div>
          <div><h3 className="text-xl font-semibold">Labelled as machine-generated</h3><p className="mt-3 text-ink-2">Every file, change set and export says so until a person accepts it. Generated apps are untrusted: they run only in sandboxes, previews sit on their own origin with a signed link that expires.</p></div>
          <div><h3 className="text-xl font-semibold">Honest about the model</h3><p className="mt-3 text-ink-2">This build uses a deterministic mock model that writes from curated templates, so you can watch the whole pipeline without an AI bill. The orchestration, review gating, merging and verification are real.</p></div>
        </div>
      </section>

      <section className="border-t border-line bg-surface-2">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <h2 className="text-3xl font-semibold">Plans differ by usage</h2>
          <div className="mt-8 grid gap-4 md:grid-cols-3">{Object.values(PLANS).map((p) => <div key={p.key} className="rounded-2xl border border-line bg-surface p-5"><h3 className="font-semibold">{p.name}</h3><p className="mt-1 text-3xl font-semibold tnum">{money(p.priceCents)}<span className="text-sm font-normal text-muted">{p.priceCents ? ' a month' : ''}</span></p><p className="mt-3 text-sm text-ink-2">{p.buildsPerMonth} builds, {compact(p.tokensPerMonth)} tokens, {p.sandboxMinutesPerMonth} sandbox minutes</p></div>)}</div>
          <p className="mt-4 text-sm text-muted">Billing is simulated: no money moves. <Link href="/pricing" className="underline">Details and plan buttons</Link></p>
        </div>
      </section>
    </>
  )
}
