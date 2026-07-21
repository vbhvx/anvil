import { q, withTx, type Tx } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import { audit } from '@/lib/audit'
import { PLANS, type PlanKey } from '@/lib/plans'
import type { User } from './identity'
import type { Tenant } from './workspaces'

/** Billing is a simulation: no payment provider is called and no money moves. Cards keep only brand, last four and expiry. */
export type CardBrand = 'visa' | 'mastercard' | 'amex' | 'card'

export function luhn(num: string): boolean {
  let sum = 0
  const d = num.replace(/\D/g, '')
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i])
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9 }
    sum += n
  }
  return d.length >= 12 && sum % 10 === 0
}
export const cardBrand = (n: string): CardBrand => (/^4/.test(n) ? 'visa' : /^(5[1-5]|2[2-7])/.test(n) ? 'mastercard' : /^3[47]/.test(n) ? 'amex' : 'card')

function needBilling(t: Tenant) { if (!t.can('billing')) throw new DomainError('FORBIDDEN', 'Only the workspace owner can manage billing.') }

export async function getBilling(workspaceId: string) {
  const sub = await q.one('SELECT * FROM subscriptions WHERE workspace_id=$1', [workspaceId])
  const cards = await q.rows('SELECT id, brand, last4, exp_month, exp_year, is_default FROM payment_cards WHERE workspace_id=$1 ORDER BY created_at', [workspaceId])
  const invoices = await q.rows('SELECT id, number, plan, amount_cents, status, issued_at FROM invoices WHERE workspace_id=$1 ORDER BY issued_at DESC', [workspaceId])
  return { sub, cards, invoices }
}

export async function addCard(t: Tenant, actor: User, input: { number: string; exp: string; cvc: string; name?: string }) {
  needBilling(t)
  const digits = input.number.replace(/[\s-]/g, '')
  if (!/^\d{12,19}$/.test(digits) || !luhn(digits)) throw new DomainError('VALIDATION', 'That card number does not look right. This is a simulation: try 4242 4242 4242 4242.', { field: 'number' })
  const m = input.exp.match(/^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/)
  if (!m) throw new DomainError('VALIDATION', 'Use MM/YY for the expiry.', { field: 'exp' })
  const month = Number(m[1]), year = m[2]!.length === 2 ? 2000 + Number(m[2]) : Number(m[2])
  if (month < 1 || month > 12 || new Date(year, month, 0, 23, 59, 59) < new Date()) throw new DomainError('VALIDATION', 'That card has expired.', { field: 'exp' })
  if (!/^\d{3,4}$/.test(input.cvc)) throw new DomainError('VALIDATION', 'Enter the 3 or 4 digit security code.', { field: 'cvc' })
  const count = (await q.one('SELECT count(*)::int AS n FROM payment_cards WHERE workspace_id=$1', [t.workspace.id])).n
  if (count >= 5) throw new DomainError('LIMIT_EXCEEDED', 'Up to 5 cards can be saved.')
  await q.exec('INSERT INTO payment_cards (id, workspace_id, brand, last4, exp_month, exp_year, is_default) VALUES ($1,$2,$3,$4,$5,$6,$7)', [newId('pay'), t.workspace.id, cardBrand(digits), digits.slice(-4), month, year, count === 0])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'billing.card_add', detail: { last4: digits.slice(-4) } })
}

export async function removeCard(t: Tenant, actor: User, cardId: string) {
  needBilling(t)
  const sub = await q.one('SELECT plan FROM subscriptions WHERE workspace_id=$1', [t.workspace.id])
  const count = (await q.one('SELECT count(*)::int AS n FROM payment_cards WHERE workspace_id=$1', [t.workspace.id])).n
  if (sub?.plan !== 'free' && count <= 1) throw new DomainError('CONFLICT', 'A paid plan needs a card on file. Add another card first, or move to Free.')
  const r = await q.one('DELETE FROM payment_cards WHERE id=$1 AND workspace_id=$2 RETURNING is_default', [cardId, t.workspace.id])
  if (!r) throw new DomainError('NOT_FOUND', 'Card not found.')
  if (r.is_default) await q.exec(`UPDATE payment_cards SET is_default=true WHERE id=(SELECT id FROM payment_cards WHERE workspace_id=$1 ORDER BY created_at LIMIT 1)`, [t.workspace.id])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'billing.card_remove', target: cardId })
}

async function addInvoice(tx: Tx, workspaceId: string, plan: PlanKey) {
  const n = await tx.one('SELECT count(*)::int AS n FROM invoices WHERE workspace_id=$1', [workspaceId])
  const num = `CAD-${new Date().getFullYear()}-${String((n?.n ?? 0) + 1).padStart(4, '0')}`
  await tx.query('INSERT INTO invoices (id, workspace_id, number, plan, amount_cents, status) VALUES ($1,$2,$3,$4,$5,$6)', [newId('inv'), workspaceId, num, plan, PLANS[plan].priceCents, 'paid'])
}

/** Move to a plan. Upgrading takes effect now and issues a (simulated, paid) invoice. Downgrading is scheduled for the end of the period. */
export async function changePlan(t: Tenant, actor: User, target: PlanKey) {
  needBilling(t)
  if (!PLANS[target]) throw new DomainError('VALIDATION', 'Unknown plan.')
  const cur = await q.one('SELECT plan, pending_plan, cancel_at_period_end FROM subscriptions WHERE workspace_id=$1', [t.workspace.id])
  if (!cur) throw new DomainError('NOT_FOUND', 'No subscription.')
  if (target === cur.plan) {
    // choosing the current plan again undoes a scheduled downgrade
    await q.exec('UPDATE subscriptions SET pending_plan=NULL, cancel_at_period_end=false WHERE workspace_id=$1', [t.workspace.id])
    return { effective: 'now' as const }
  }
  if (PLANS[target].priceCents > PLANS[cur.plan as PlanKey].priceCents) {
    const cards = (await q.one('SELECT count(*)::int AS n FROM payment_cards WHERE workspace_id=$1', [t.workspace.id])).n
    if (!cards) throw new DomainError('VALIDATION', 'Add a card to upgrade. Billing is simulated: no money moves.', { field: 'card' })
    await withTx(async (tx) => {
      await tx.query(`UPDATE subscriptions SET plan=$2, pending_plan=NULL, cancel_at_period_end=false, period_start=now(), period_end=now() + interval '30 days' WHERE workspace_id=$1`, [t.workspace.id, target])
      await tx.query(`UPDATE workspaces SET plan=$2 WHERE id=$1`, [t.workspace.id, target])
      await addInvoice(tx, t.workspace.id, target)
    })
    await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'billing.upgrade', detail: { plan: target } })
    return { effective: 'now' as const }
  }
  await q.exec(`UPDATE subscriptions SET pending_plan=$2, cancel_at_period_end=$3 WHERE workspace_id=$1`, [t.workspace.id, target, target === 'free'])
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'billing.downgrade_scheduled', detail: { plan: target } })
  return { effective: 'period_end' as const }
}

export async function cancelSubscription(t: Tenant, actor: User) {
  needBilling(t)
  const cur = await q.one('SELECT plan FROM subscriptions WHERE workspace_id=$1', [t.workspace.id])
  if (cur?.plan === 'free') throw new DomainError('INVALID_STATE', 'You are on the Free plan: there is nothing to cancel.')
  return changePlan(t, actor, 'free')
}

export async function resumeSubscription(t: Tenant, actor: User) {
  needBilling(t)
  const r = await q.one(`UPDATE subscriptions SET pending_plan=NULL, cancel_at_period_end=false WHERE workspace_id=$1 AND (cancel_at_period_end OR pending_plan IS NOT NULL) RETURNING workspace_id`, [t.workspace.id])
  if (!r) throw new DomainError('INVALID_STATE', 'The subscription is not scheduled to end.')
  await audit({ workspaceId: t.workspace.id, actor: { id: actor.id, label: actor.name }, action: 'billing.resume' })
}

/** Called by maintenance: apply scheduled downgrades and renew Pro periods (simulated charge, new invoice). */
export async function runBillingCycle(): Promise<number> {
  const due = await q.rows(`SELECT workspace_id, plan, pending_plan FROM subscriptions WHERE period_end < now()`)
  for (const s of due) {
    await withTx(async (tx) => {
      if (s.pending_plan) {
        await tx.query(`UPDATE subscriptions SET plan=$2, pending_plan=NULL, cancel_at_period_end=false, period_start=now(), period_end=now() + interval '30 days' WHERE workspace_id=$1`, [s.workspace_id, s.pending_plan])
        await tx.query(`UPDATE workspaces SET plan=$2 WHERE id=$1`, [s.workspace_id, s.pending_plan])
        if (s.pending_plan !== 'free') await addInvoice(tx, s.workspace_id, s.pending_plan)
      } else {
        await tx.query(`UPDATE subscriptions SET period_start=now(), period_end=now() + interval '30 days' WHERE workspace_id=$1`, [s.workspace_id])
        if (s.plan !== 'free') await addInvoice(tx, s.workspace_id, s.plan)
      }
    })
  }
  return due.length
}
