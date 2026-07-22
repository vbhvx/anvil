import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, PageHeader, Table } from '@/components/app/shell'
import { requireTenant } from '@/lib/server/session'
import { getAnalytics, parseRange, RANGES } from '@/modules/insights'
import { compact } from '@/lib/plans'

export const metadata: Metadata = { title: 'Analytics' }
export const dynamic = 'force-dynamic'

export default async function Analytics({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ days?: string }> }) {
  const { ws } = await params
  const days = parseRange((await searchParams).days)
  const { tenant } = await requireTenant(ws, 'analytics')
  const a = await getAnalytics(tenant.workspace.id, days)
  const pct = (n: number | null) => (n === null ? 'no finished builds' : `${Math.round(n * 100)}%`)
  const stats: [string, string][] = [
    ['Build success rate', pct(a.successRate)], ['Builds', String(a.builds)], ['Repair cycles', String(a.repairCycles)], ['Tasks revised after review', `${a.revisedTasks} of ${a.tasks}`],
    ['Tokens', compact(a.tokens)], ['Model cost (mock prices)', `$${(a.costMicros / 1_000_000).toFixed(2)}`], ['Sandbox time', `${Math.ceil(a.sandboxSeconds / 60)} min`],
    ['Requirement coverage', a.coverage.total ? `${a.coverage.verified} of ${a.coverage.total} verified` : 'no succeeded builds'],
  ]
  return (
    <>
      <PageHeader title="Analytics" sub="How builds are going. Failures are split by cause so a bad spec is not counted as Anvil failing.">
        <nav aria-label="Range" className="flex gap-1 text-sm">{RANGES.map((r) => <Link key={r} href={`?days=${r}`} aria-current={r === days ? 'page' : undefined} className={`rounded-lg px-3 py-1.5 ${r === days ? 'bg-accent-soft font-medium text-accent' : 'text-ink-2 hover:bg-surface-2'}`}>{r} days</Link>)}</nav>
      </PageHeader>
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{stats.map(([l, v]) => <div key={l} className="rounded-2xl border border-line bg-surface p-4"><dt className="text-sm text-ink-2">{l}</dt><dd className="mt-1 text-xl font-semibold tnum">{v}</dd></div>)}</dl>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card title="Builds by outcome">{Object.keys(a.byStatus).length === 0 ? <p className="text-ink-2">No builds in this window.</p> : <Table head={['Outcome', 'Builds']} caption="Builds by outcome">{Object.entries(a.byStatus).map(([s, n]) => <tr key={s}><td>{s.replace('_', ' ')}</td><td className="tnum">{n}</td></tr>)}</Table>}</Card>
        <Card title="Failure causes">{a.causes.length === 0 ? <p className="text-ink-2">No categorised failures.</p> : <Table head={['Cause', 'Events']} caption="Failure causes">{a.causes.map((c: any) => <tr key={c.category}><td>{c.category}</td><td className="tnum">{c.n}</td></tr>)}</Table>}</Card>
        <Card title="Builds per day" className="lg:col-span-2">{a.daily.length === 0 ? <p className="text-ink-2">Nothing yet.</p> : <Table head={['Day', 'Builds', 'Succeeded']} caption="Builds per day">{a.daily.map((d: any) => <tr key={String(d.day)}><td>{new Date(d.day).toLocaleDateString()}</td><td className="tnum">{d.builds}</td><td className="tnum">{d.ok}</td></tr>)}</Table>}</Card>
      </div>
    </>
  )
}
