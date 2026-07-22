import type { Metadata } from 'next'
import { Card, Table } from '@/components/app/shell'
import { requireTenant } from '@/lib/server/session'
import { getBuild, getBuildReport } from '@/modules/builds'
import { q } from '@/lib/db'

export const metadata: Metadata = { title: 'Build cost' }
export const dynamic = 'force-dynamic'

export default async function Cost({ params }: { params: Promise<{ ws: string; proj: string; id: string }> }) {
  const { ws, id } = await params
  const { tenant } = await requireTenant(ws, 'builds')
  const b = await getBuild(tenant, id)
  const report = await getBuildReport(b.id)
  const byAgent = await q.rows(`SELECT agent_ref, model, count(*)::int AS calls, sum(tokens_in)::int AS tin, sum(tokens_out)::int AS tout, sum(cost_micros)::bigint AS cost FROM llm_calls WHERE build_id=$1 GROUP BY agent_ref, model ORDER BY cost DESC`, [b.id])
  const usd = (m: number | string) => `$${(Number(m) / 1_000_000).toFixed(4)}`
  return (
    <div className="grid gap-5">
      <dl className="grid gap-4 sm:grid-cols-4">
        {[['Tokens', b.spentTokens.toLocaleString('en')], ['Model cost (mock prices)', usd(b.spentCostMicros)], ['Sandbox time', `${b.sandboxSeconds} s`], ['Model calls', String(report.cost.llmCalls)]].map(([l, v]) => <div key={l} className="rounded-2xl border border-line bg-surface p-4"><dt className="text-sm text-ink-2">{l}</dt><dd className="mt-1 text-2xl font-semibold tnum">{v}</dd></div>)}
      </dl>
      <Card title="By agent"><Table head={['Agent', 'Model', 'Calls', 'Tokens in', 'Tokens out', 'Cost']} caption="Model calls by agent">{byAgent.map((r: any, i: number) => <tr key={i}><td className="font-mono text-[13px]">{r.agent_ref}</td><td className="text-[13px]">{r.model}</td><td className="tnum">{r.calls}</td><td className="tnum">{r.tin.toLocaleString('en')}</td><td className="tnum">{r.tout.toLocaleString('en')}</td><td className="tnum">{usd(r.cost)}</td></tr>)}</Table></Card>
      <p className="text-[13px] text-muted">Costs use a mock price card; the mock provider makes no paid calls. Budgets: {b.budgets.max_tokens.toLocaleString('en')} tokens, {usd(b.budgets.max_cost_micros)}, {b.budgets.max_wall_minutes} minutes, {b.budgets.max_repair_cycles} repair cycles.</p>
    </div>
  )
}
