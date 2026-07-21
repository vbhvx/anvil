import type { Metadata } from 'next'
import Link from 'next/link'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input } from '@/components/ui/field'
import { resetAction } from './actions'

export const metadata: Metadata = { title: 'Choose a new password' }

export default async function Reset({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams
  if (!token) return (<><h1 className="text-2xl font-semibold">Link missing</h1><p className="mt-3 text-ink-2">Open the link from your email, or <Link href="/forgot-password" className="text-accent underline">request a new one</Link>.</p></>)
  return (
    <>
      <h1 className="text-2xl font-semibold">Choose a new password</h1>
      <p className="mt-2 text-ink-2">You will be signed out everywhere and asked to log in again.</p>
      <ActionForm action={resetAction} submit="Set new password" className="mt-5 grid gap-4" submitClassName="w-full">
        <input type="hidden" name="token" value={token} />
        <Field label="New password" htmlFor="password" hint="8 characters or more."><Input id="password" name="password" type="password" autoComplete="new-password" minLength={8} required /></Field>
      </ActionForm>
    </>
  )
}
