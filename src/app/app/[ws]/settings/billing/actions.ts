'use server'
import { revalidatePath } from 'next/cache'
import { run, str, type ActionState } from '@/lib/server/actions'
import { actionTenant } from '@/lib/server/session'
import { addCard, cancelSubscription, changePlan, removeCard, resumeSubscription } from '@/modules/billing'
import type { PlanKey } from '@/lib/plans'

const done = (ws: string, message: string): ActionState => { revalidatePath(`/app/${ws}/settings/billing`); revalidatePath('/app', 'layout'); return { ok: true, message } }
export async function planAction(ws: string, plan: PlanKey, _: ActionState) { return run(async () => { const { user, tenant } = await actionTenant(ws); const r = await changePlan(tenant, user, plan); return done(ws, r.effective === 'now' ? `You are on ${plan === 'pro' ? 'Pro' : 'Free'}.` : 'Scheduled: you move to Free at the end of the period.') }) }
export async function cancelAction(ws: string, _: ActionState) { return run(async () => { const { user, tenant } = await actionTenant(ws); await cancelSubscription(tenant, user); return done(ws, 'Cancelled at the end of the period. You keep your plan until then.') }) }
export async function resumeAction(ws: string, _: ActionState) { return run(async () => { const { user, tenant } = await actionTenant(ws); await resumeSubscription(tenant, user); return done(ws, 'Resumed. Your plan continues.') }) }
export async function addCardAction(ws: string, _: ActionState, fd: FormData) { return run(async () => { const { user, tenant } = await actionTenant(ws); await addCard(tenant, user, { number: str(fd, 'number'), exp: str(fd, 'exp'), cvc: str(fd, 'cvc') }); return done(ws, 'Card saved (simulated).') }) }
export async function removeCardAction(ws: string, id: string, _: ActionState) { return run(async () => { const { user, tenant } = await actionTenant(ws); await removeCard(tenant, user, id); return done(ws, 'Card removed.') }) }
