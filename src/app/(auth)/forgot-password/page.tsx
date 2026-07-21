import type { Metadata } from 'next'
import Link from 'next/link'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input } from '@/components/ui/field'
import { forgotAction } from './actions'

export const metadata: Metadata = { title: 'Reset your password' }

export default function Forgot() {
  return (
    <>
      <h1 className="text-2xl font-semibold">Reset your password</h1>
      <p className="mt-2 text-ink-2">Enter your email and we will send a link.</p>
      <ActionForm action={forgotAction} submit="Send reset link" className="mt-5 grid gap-4" submitClassName="w-full"><Field label="Email" htmlFor="email"><Input id="email" name="email" type="email" autoComplete="email" required /></Field></ActionForm>
      <p className="mt-6 text-center text-sm"><Link href="/login" className="text-accent underline">Back to log in</Link></p>
    </>
  )
}
