import type { Metadata } from 'next'
import { LinkButton } from '@/components/ui/button'
import { PLANS, compact, money } from '@/lib/plans'

export const metadata: Metadata = { title: 'Pricing' }

export default function Pricing() {
  const rows: [string, (p: (typeof PLANS)['free']) => string][] = [['Builds per month', (p) => String(p.buildsPerMonth)], ['Model tokens per month', (p) => compact(p.tokensPerMonth)], ['Sandbox minutes per month', (p) => String(p.sandboxMinutesPerMonth)], ['Largest plan', (p) => `${p.maxTasks} tasks`], ['Tasks in parallel', (p) => String(p.parallelism)], ['Build history kept', (p) => `${p.retentionDays} days`]]
  return (
    <>
      <section className="mx-auto max-w-6xl px-4 pb-6 pt-14 sm:px-6">
        <h1 className="rise text-4xl font-semibold sm:text-5xl">Pricing</h1>
        <p className="rise rise-1 mt-4 max-w-2xl text-lg text-ink-2">The plans differ by how much you can build, not by what you can do. Billing is a simulation: it runs in test mode, no card is charged and no money moves.</p>
      </section>
      <section className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="grid gap-4 md:grid-cols-3">
          {Object.values(PLANS).map((p) => (
            <div key={p.key} className="flex flex-col rounded-2xl border border-line bg-surface p-6">
              <h2 className="text-xl font-semibold">{p.name}</h2><p className="mt-1 text-ink-2">{p.blurb}</p>
              <p className="mt-4 text-4xl font-semibold tnum">{money(p.priceCents)}<span className="text-base font-normal text-muted">{p.priceCents ? ' a month' : ''}</span></p>
              <ul className="mt-5 grid gap-2 text-sm">{rows.map(([l, f]) => <li key={l} className="flex justify-between gap-3 border-b border-line pb-2"><span className="text-ink-2">{l}</span><span className="font-medium tnum">{f(p)}</span></li>)}</ul>
              <div className="mt-6"><LinkButton href={`/signup?plan=${p.key}`} variant={p.key === 'pro' ? 'primary' : 'secondary'} className="w-full">{p.priceCents ? `Choose ${p.name}` : 'Start free'}</LinkButton></div>
            </div>
          ))}
        </div>
        <p className="mt-6 max-w-3xl text-sm text-ink-2">Roles in a workspace (owner, admin, builder, reviewer, viewer) are the same on every plan. A build that runs out of tokens, cost or time stops and keeps the partial result. Upgrading takes effect at once; downgrading or cancelling applies at the end of the period.</p>
      </section>
    </>
  )
}
