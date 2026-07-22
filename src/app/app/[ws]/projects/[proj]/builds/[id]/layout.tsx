import Link from 'next/link'
import { Card } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { StatusBadge } from '@/components/ui/status'
import { LiveRefresh } from '@/components/app/live-refresh'
import { requireTenant } from '@/lib/server/session'
import { getBuild } from '@/modules/builds'
import { commandAction } from '../../../actions'
import { BuildTabs } from './tabs'
import { notFound } from 'next/navigation'
import { isDomainError } from '@/lib/errors'

export const dynamic = 'force-dynamic'
const ACTIVE = ['planning', 'building', 'assembling', 'verifying', 'repairing']

export default async function BuildLayout({ children, params }: { children: React.ReactNode; params: Promise<{ ws: string; proj: string; id: string }> }) {
  const { ws, proj, id } = await params
  const { tenant } = await requireTenant(ws, `projects/${proj}/builds/${id}`)
  const b = await getBuild(tenant, id).catch((e) => { if (isDomainError(e)) notFound(); throw e })
  if (b.projectSlug !== proj) notFound()
  const active = ACTIVE.includes(b.status)
  const canRun = tenant.can('start_build')
  const pct = Math.min(100, Math.round((b.spentTokens / b.budgets.max_tokens) * 100))
  return (
    <div className="grid gap-5">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3"><h2 className="text-lg font-semibold">Build #{b.number}</h2><StatusBadge status={b.status} />{b.paused && <StatusBadge status="paused" />}{b.planState === 'awaiting_approval' && <StatusBadge status="awaiting_approval" />}<LiveRefresh ws={ws} build={b.id} active={active} /></div>
          {active && canRun && (
            <div className="flex flex-wrap gap-2">
              {b.paused ? <ActionForm action={commandAction.bind(null, ws, b.id, 'resume', {})} submit="Resume" variant="secondary" size="sm">{null}</ActionForm> : <ActionForm action={commandAction.bind(null, ws, b.id, 'pause', {})} submit="Pause" variant="secondary" size="sm">{null}</ActionForm>}
              <ActionForm action={commandAction.bind(null, ws, b.id, 'cancel', {})} submit="Cancel build" variant="ghost" size="sm">{null}</ActionForm>
            </div>
          )}
        </div>
        <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-4">
          <div><dt className="text-muted">Base commit</dt><dd className="font-mono text-[13px]">{b.baseCommit?.slice(0, 10) ?? 'not yet'}</dd></div>
          <div><dt className="text-muted">Head commit</dt><dd className="font-mono text-[13px]">{b.headCommit?.slice(0, 10) ?? 'not yet'}</dd></div>
          <div><dt className="text-muted">Budget used</dt><dd><span className="tnum">{b.spentTokens.toLocaleString('en')}</span> of {b.budgets.max_tokens.toLocaleString('en')} tokens</dd><div role="meter" aria-label="Token budget" aria-valuemin={0} aria-valuemax={b.budgets.max_tokens} aria-valuenow={b.spentTokens} className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2"><div className={`h-full ${pct > 85 ? 'bg-bad' : 'bg-accent'}`} style={{ width: `${pct}%` }} /></div></div>
          <div><dt className="text-muted">Repair cycles</dt><dd className="tnum">{b.repairCycles} of {b.budgets.max_repair_cycles}</dd></div>
        </dl>
        {b.planState === 'awaiting_approval' && <p className="mt-3 text-sm"><Link href={`/app/${ws}/projects/${proj}/plan`} className="font-medium text-accent underline">Review and approve the plan</Link> to start the build.</p>}
        {b.result?.pause_reason === 'escalation' && <p className="mt-3 text-sm text-warn">Paused: the agents could not agree after three rounds. A reviewer needs to decide on the change set under Change sets (or in Reviews).</p>}
        {b.status === 'partial' && <p className="mt-3 text-sm text-warn">Partial: verification did not fully pass ({b.result?.reason ?? 'see the report'}). The repository is kept; open the Verification tab for the evidence.</p>}
        {b.status === 'budget_exceeded' && <p className="mt-3 text-sm text-bad">The {String(b.result?.reason ?? '').replace('_', ' ')} budget ran out. Partial results are kept.</p>}
      </Card>
      <BuildTabs base={`/app/${ws}/projects/${proj}/builds/${b.id}`} />
      <div>{children}</div>
    </div>
  )
}
