import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, PageHeader } from '@/components/app/shell'
import { LinkButton } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status'
import { Check as Tick, Ring } from '@/components/ui/icons'
import { requireTenant } from '@/lib/server/session'
import { getDashboard } from '@/modules/insights'
import { getChecklist } from '@/modules/onboarding'
import { reviewCount } from '@/modules/reviews'
import { compact } from '@/lib/plans'
import { timeAgo } from '@/lib/utils'

export const metadata: Metadata = { title: 'Dashboard' }
export const dynamic = 'force-dynamic'

export default async function Dashboard({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { user, tenant } = await requireTenant(ws, 'dashboard')
  const [d, checklist, reviews] = await Promise.all([getDashboard(tenant.workspace.id, tenant.workspace.plan), getChecklist(user, tenant.workspace.id, ws), reviewCount(tenant.workspace.id)])
  const open = checklist.filter((c) => !c.done)
  const stats: [string, string | number, string][] = [['Projects', d.projects, `/app/${ws}/projects`], ['Builds this month', d.builds_month, `/app/${ws}/builds`], ['Reviews waiting', reviews, `/app/${ws}/reviews`], ['Token spend this month', compact(d.tokens_month), `/app/${ws}/analytics`]]
  const meters = [['Builds', d.usage.builds.used, d.usage.builds.limit, ''], ['Tokens', d.usage.tokens.used, d.usage.tokens.limit, ''], ['Sandbox minutes', d.usage.sandboxMinutes.used, d.usage.sandboxMinutes.limit, '']] as const
  return (
    <>
      <PageHeader title="Dashboard" sub={`${tenant.workspace.name}: turn a spec into a verified app.`}>
        {tenant.can('edit_spec') && <LinkButton href={`/app/${ws}/projects/new`}>New project</LinkButton>}
        <LinkButton href={`/app/${ws}/reviews`} variant="secondary">Open review queue</LinkButton>
        <LinkButton href={`/app/${ws}/builds`} variant="secondary">Start build</LinkButton>
        <LinkButton href="/explore" variant="secondary">Browse samples</LinkButton>
      </PageHeader>
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map(([l, v, h]) => <Link key={l} href={h} className="rounded-2xl border border-line bg-surface p-4 hover:border-line-strong"><dt className="text-sm text-ink-2">{l}</dt><dd className="mt-1 text-3xl font-semibold tnum">{v}</dd></Link>)}
      </dl>
      <div className="mt-6 grid gap-6 lg:grid-cols-[1.3fr_1fr]">
        <div className="grid content-start gap-6">
          <Card title="Recent builds" aside={<Link href={`/app/${ws}/builds`} className="text-sm text-accent underline">All builds</Link>}>
            {d.recent.length === 0 ? <p className="text-ink-2">No builds yet. Create a project, approve its requirements and start one.</p> : (
              <ul className="divide-y divide-line">{d.recent.map((b: any) => <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm"><Link href={`/app/${ws}/projects/${b.project_slug}/builds/${b.id}/timeline`} className="font-medium hover:underline">{b.project_name} #{b.number}</Link><span className="flex items-center gap-3"><StatusBadge status={b.status} /><span className="text-[13px] text-muted">{timeAgo(b.created_at)}</span></span></li>)}</ul>
            )}
          </Card>
          <Card title={`Plan usage: ${d.plan.name}`} aside={<Link href={`/app/${ws}/settings/billing`} className="text-sm text-accent underline">Billing</Link>}>
            <div className="grid gap-4 sm:grid-cols-3">{meters.map(([l, u, lim]) => { const pct = Math.min(100, Math.round((u / lim) * 100)); return <div key={l}><p className="text-sm text-ink-2">{l}</p><p className="text-lg font-semibold tnum">{compact(u)} <span className="text-sm font-normal text-muted">of {compact(lim)}</span></p><div role="meter" aria-label={l} aria-valuemin={0} aria-valuemax={lim} aria-valuenow={u} className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2"><div className={`h-full ${pct >= 90 ? 'bg-bad' : 'bg-accent'}`} style={{ width: `${pct}%` }} /></div></div> })}</div>
          </Card>
        </div>
        <Card title="Get started" aside={<span className="text-[13px] text-muted">{checklist.length - open.length} of {checklist.length}</span>}>
          <ol className="grid gap-2.5">
            {checklist.map((it) => (
              <li key={it.key} className="flex items-start gap-2.5 text-sm"><span className={it.done ? 'mt-0.5 text-ok' : 'mt-0.5 text-muted'}>{it.done ? <Tick width={16} height={16} /> : <Ring width={16} height={16} />}</span>
                <span>{it.href && !it.done ? <Link href={it.href} className="font-medium underline decoration-line-strong hover:decoration-accent">{it.title}</Link> : <span className={it.done ? 'text-ink-2' : 'font-medium'}>{it.title}</span>}<span className="sr-only">{it.done ? ' (done)' : ' (not done)'}</span><span className="block text-[13px] text-muted">{it.hint}</span></span></li>
            ))}
          </ol>
        </Card>
      </div>
    </>
  )
}
