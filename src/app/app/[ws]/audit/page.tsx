import type { Metadata } from 'next'
import { PageHeader } from '@/components/app/shell'
import { Input } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { searchAudit } from '@/modules/insights'
import { timeAgo } from '@/lib/utils'

export const metadata: Metadata = { title: 'Audit' }
export const dynamic = 'force-dynamic'

const KINDS = [['', 'Everything'], ['requirements', 'Requirements'], ['build', 'Builds'], ['plan', 'Plans'], ['export', 'Exports'], ['preview', 'Previews'], ['api_key', 'API keys'], ['member', 'Members'], ['billing', 'Billing'], ['workspace', 'Workspace']] as const

export default async function Audit({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ q?: string; kind?: string }> }) {
  const { ws } = await params
  const sp = await searchParams
  const { tenant } = await requireTenant(ws, 'audit')
  const rows = await searchAudit(tenant.workspace.id, { q: sp.q?.slice(0, 80), kind: KINDS.some(([k]) => k === sp.kind) ? sp.kind : undefined })
  return (
    <>
      <PageHeader title="Audit" sub="Approvals, plan decisions, exports with their destination, key changes and deletions." />
      <form role="search" className="mb-4 flex flex-wrap gap-2"><label className="sr-only" htmlFor="aq">Search the audit log</label><Input id="aq" name="q" defaultValue={sp.q ?? ''} placeholder="Search actor, action or target" className="max-w-sm" />{sp.kind && <input type="hidden" name="kind" value={sp.kind} />}<button className="h-10 rounded-lg border border-line-strong px-4 text-sm font-medium hover:bg-surface-2">Search</button></form>
      <nav aria-label="Filter" className="mb-4 flex flex-wrap gap-2 text-sm">{KINDS.map(([k, l]) => <a key={k} href={k ? `?kind=${k}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ''}` : sp.q ? `?q=${encodeURIComponent(sp.q)}` : '?'} aria-current={(sp.kind ?? '') === k ? 'page' : undefined} className={`rounded-lg px-3 py-1 ${(sp.kind ?? '') === k ? 'bg-accent-soft font-medium text-accent' : 'text-ink-2 hover:bg-surface-2'}`}>{l}</a>)}</nav>
      {rows.length === 0 ? <p className="text-ink-2">Nothing recorded for that filter.</p> : (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">{rows.map((r: any) => (
          <li key={r.id} className="flex flex-wrap items-baseline gap-x-3 px-4 py-3 text-sm"><span className="font-medium">{r.actor_label}</span><span className="font-mono text-[13px] text-ink-2">{r.action}</span>{r.target && <span className="font-mono text-[12.5px]">{r.target}</span>}{r.detail && Object.keys(r.detail).length > 0 && <span className="min-w-0 truncate text-[13px] text-muted">{JSON.stringify(r.detail).slice(0, 140)}</span>}<time className="ml-auto text-[13px] text-muted" dateTime={new Date(r.created_at).toISOString()}>{timeAgo(r.created_at)}</time></li>
        ))}</ul>
      )}
    </>
  )
}
