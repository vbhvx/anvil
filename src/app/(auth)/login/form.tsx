'use client'
import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'
import { Field, Input } from '@/components/ui/field'
import { buttonClass } from '@/components/ui/button'
import { loginAction } from './actions'

function Btn({ children, name, value, variant = 'primary' }: { children: React.ReactNode; name?: string; value?: string; variant?: 'primary' | 'secondary' }) {
  const { pending } = useFormStatus()
  return <button type="submit" name={name} value={value} disabled={pending} className={buttonClass(variant, 'md', 'w-full')}>{pending ? 'Working...' : children}</button>
}

export function LoginForm({ next }: { next?: string }) {
  const [state, action] = useActionState(loginAction, null)
  const [email, setEmail] = useState('')
  return (
    <form action={action} className="mt-5 grid gap-4" noValidate>
      {next && <input type="hidden" name="next" value={next} />}
      <Field label="Email" htmlFor="email"><Input id="email" name="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={state?.field === 'email' || undefined} /></Field>
      <Field label="Password" htmlFor="password"><Input id="password" name="password" type="password" autoComplete="current-password" required /></Field>
      {state && !state.ok && state.error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{state.error}</p>}
      {state?.code === 'ACCOUNT_DEACTIVATED' ? <Btn name="reactivate" value="1">Reactivate and log in</Btn> : <Btn>Log in</Btn>}
    </form>
  )
}
