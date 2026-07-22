import type { Metadata } from 'next'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { getBilling } from '@/modules/billing'
import { compact, money, PLANS, type PlanKey } from '@/lib/plans'
import { usageFor } from '@/modules/builds'
import { addCardAction, cancelAction, planAction, removeCardAction, resumeAction } from './actions'

export const metadata: Metadata = { title: 'Billing and plan' }
export const dynamic = 'force-dynamic'

export default async function Billing({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { user, tenant } = await requireTenant(ws, 'settings/billing')
  const { sub, cards, invoices } = await getBilling(tenant.workspace.id)
  const owner = tenant.can('billing')
  const cur = PLANS[sub.plan as PlanKey]
  const usage = await usageFor(tenant.workspace.id, tenant.workspace.plan)
  const end = new Date(sub.period_end).toLocaleDateString('en', { dateStyle: 'long' })
  const meters = [['Builds this month', usage.builds.used, usage.builds.limit, ''], ['Tokens this month', usage.tokens.used, usage.tokens.limit, ''], ['Sandbox minutes', usage.sandboxMinutes.used, usage.sandboxMinutes.limit, ' min']] as const
  return (
    <div className="grid gap-10">
      <p role="note" className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">Billing is simulated (test mode). No payment is taken, cards are checked for format only, and invoices are records, not charges.</p>
      {user.planIntent && user.planIntent !== sub.plan && owner && <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">You picked the {PLANS[user.planIntent as PlanKey]?.name} plan when you signed up. Choose it below when you are ready.</p>}
      <section aria-labelledby="usage"><h2 id="usage" className="text-lg font-semibold">Usage this month</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
          {meters.map(([label, used, limit, unit]) => { const pct = Math.min(100, Math.round((used / limit) * 100)); return (
            <div key={label} className="rounded-xl border border-line bg-surface p-4"><p className="text-sm text-ink-2">{label}</p><p className="mt-1 text-xl font-semibold tnum">{compact(used)}{unit} <span className="text-sm font-normal text-muted">of {compact(limit)}{unit}</span></p>
              <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used} className="mt-3 h-2 overflow-hidden rounded-full bg-surface-2"><div className={`h-full ${pct >= 90 ? 'bg-bad' : 'bg-accent'}`} style={{ width: `${pct}%` }} /></div></div>) })}
        </div>
      </section>
      <section aria-labelledby="plan"><h2 id="plan" className="text-lg font-semibold">Plan</h2>
        <p className="mt-1 text-ink-2">You are on <strong>{cur.name}</strong>.{sub.cancel_at_period_end ? ` It ends on ${end}; you then move to ${PLANS[(sub.pending_plan ?? 'free') as PlanKey].name}.` : sub.pending_plan ? ` On ${end} you move to ${PLANS[sub.pending_plan as PlanKey].name}.` : sub.plan !== 'free' ? ` Renews on ${end}.` : ''}</p>
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          {Object.values(PLANS).map((p) => (
            <div key={p.key} className={`rounded-2xl border p-5 ${p.key === sub.plan ? 'border-accent bg-surface' : 'border-line'}`}>
              <h3 className="font-semibold">{p.name} <span className="font-normal text-muted">{money(p.priceCents)}{p.priceCents ? ' per month' : ''}</span></h3>
              <p className="mt-1 text-sm text-ink-2">{p.buildsPerMonth} builds, {compact(p.tokensPerMonth)} tokens, {p.sandboxMinutesPerMonth} sandbox minutes a month</p>
              <div className="mt-3">{p.key === sub.plan ? <span className="text-sm font-medium text-accent">Current plan</span> : owner ? <ActionForm action={planAction.bind(null, ws, p.key)} submit={p.priceCents > cur.priceCents ? `Upgrade to ${p.name}` : `Move to ${p.name}`} variant={p.priceCents > cur.priceCents ? 'primary' : 'secondary'} size="sm">{null}</ActionForm> : <span className="text-[13px] text-muted">Only the owner changes plans.</span>}</div>
            </div>
          ))}
        </div>
        {owner && sub.plan !== 'free' && <div className="mt-4">{sub.cancel_at_period_end || sub.pending_plan ? <ActionForm action={resumeAction.bind(null, ws)} submit="Keep my plan" variant="secondary" size="sm">{null}</ActionForm> : <ActionForm action={cancelAction.bind(null, ws)} submit="Cancel at period end" variant="ghost" size="sm">{null}</ActionForm>}</div>}
      </section>
      <section aria-labelledby="cards"><h2 id="cards" className="text-lg font-semibold">Payment cards</h2>
        {cards.length === 0 ? <p className="mt-2 text-ink-2">No card. Upgrading needs one.</p> : <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-surface">{cards.map((c: any) => <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"><span className="font-medium capitalize">{c.brand} ending {c.last4}</span><span className="flex items-center gap-3 text-muted">expires {String(c.exp_month).padStart(2, '0')}/{String(c.exp_year).slice(-2)}{c.is_default ? ' · default' : ''}{owner && <ActionForm action={removeCardAction.bind(null, ws, c.id)} submit="Remove" variant="ghost" size="sm">{null}</ActionForm>}</span></li>)}</ul>}
        {owner && (
          <ActionForm action={addCardAction.bind(null, ws)} submit="Add card" variant="secondary" resetOnSuccess className="mt-4 grid max-w-md gap-3">
            <Field label="Card number" htmlFor="number" hint="Try 4242 4242 4242 4242. Only the brand and last four digits are kept."><Input id="number" name="number" inputMode="numeric" autoComplete="off" /></Field>
            <div className="grid grid-cols-2 gap-3"><Field label="Expires (MM/YY)" htmlFor="exp"><Input id="exp" name="exp" placeholder="12/30" autoComplete="off" /></Field><Field label="Security code" htmlFor="cvc"><Input id="cvc" name="cvc" inputMode="numeric" autoComplete="off" /></Field></div>
          </ActionForm>
        )}
      </section>
      <section aria-labelledby="inv"><h2 id="inv" className="text-lg font-semibold">Invoices</h2>
        {invoices.length === 0 ? <p className="mt-2 text-ink-2">None yet. The Free plan has no invoices.</p> : (
          <div className="mt-3 overflow-x-auto rounded-2xl border border-line bg-surface"><table className="w-full min-w-[420px] text-left text-sm"><caption className="sr-only">Invoices</caption><thead className="border-b border-line text-muted"><tr><th className="px-4 py-2.5 font-medium">Number</th><th className="px-4 py-2.5 font-medium">Date</th><th className="px-4 py-2.5 font-medium">Plan</th><th className="px-4 py-2.5 font-medium">Amount</th><th className="px-4 py-2.5 font-medium">Status</th></tr></thead>
            <tbody>{invoices.map((i: any) => <tr key={i.id} className="border-b border-line last:border-0"><td className="px-4 py-2.5 font-mono text-[13px]">{i.number}</td><td className="px-4 py-2.5 text-ink-2">{new Date(i.issued_at).toLocaleDateString()}</td><td className="px-4 py-2.5">{i.plan}</td><td className="px-4 py-2.5 tnum">{money(i.amount_cents)}</td><td className="px-4 py-2.5">{i.status} (simulated)</td></tr>)}</tbody></table></div>
        )}
      </section>
    </div>
  )
}
