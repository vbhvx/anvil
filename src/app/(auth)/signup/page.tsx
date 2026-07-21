import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input } from '@/components/ui/field'
import { homeFor, optionalAuth } from '@/lib/server/session'
import { isPlanKey, PLANS } from '@/lib/plans'
import { SAMPLES } from '@/lib/samples'
import { OAuthButtons } from '../oauth-buttons'
import { signupAction } from './actions'

export const metadata: Metadata = { title: 'Sign up' }

export default async function Signup({ searchParams }: { searchParams: Promise<{ plan?: string; sample?: string }> }) {
  const auth = await optionalAuth()
  if (auth) redirect(await homeFor(auth.user))
  const { plan, sample } = await searchParams
  const chosenSample = sample ? SAMPLES.find((s) => s.slug === sample) : null
  const chosen = plan && isPlanKey(plan) ? PLANS[plan] : null
  return (
    <>
      <h1 className="text-2xl font-semibold">Create your account</h1>
      {chosen && <p className="mt-3 rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">You chose the {chosen.name} plan: {chosen.buildsPerMonth} builds a month.  You can change it later in Billing.</p>}
      {chosenSample && <p className="mt-3 rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">You are starting from the {chosenSample.name} sample. After setup it is waiting on the New project page.</p>}
      <ActionForm action={signupAction} submit="Create account" className="mt-5 grid gap-4" submitClassName="w-full">
        {chosen && <input type="hidden" name="plan" value={chosen.key} />}
        {chosenSample && <input type="hidden" name="sample" value={chosenSample.slug} />}
        <Field label="Name" htmlFor="name"><Input id="name" name="name" autoComplete="name" required /></Field>
        <Field label="Work email" htmlFor="email"><Input id="email" name="email" type="email" autoComplete="email" required /></Field>
        <Field label="Password" htmlFor="password" hint="12 characters or more. Checked against lists of breached passwords."><Input id="password" name="password" type="password" autoComplete="new-password" minLength={12} required /></Field>
      </ActionForm>
      <OAuthButtons />
      <p className="mt-6 text-center text-sm text-ink-2">Already have an account? <Link href="/login" className="font-medium text-accent underline">Log in</Link></p>
    </>
  )
}
