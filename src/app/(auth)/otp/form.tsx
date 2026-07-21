'use client'
import { useActionState } from 'react'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input } from '@/components/ui/field'
import { Button } from '@/components/ui/button'
import { emailCodeAction, verifyOtpAction } from './actions'

export function OtpForm({ next }: { next?: string }) {
  const [mail, send, pending] = useActionState(async () => emailCodeAction(), null)
  return (
    <>
      <ActionForm action={verifyOtpAction} submit="Verify" className="mt-5 grid gap-4" submitClassName="w-full">
        {next && <input type="hidden" name="next" value={next} />}
        <Field label="Code" htmlFor="code" hint="An authenticator code, an emailed 6-digit code, or a recovery code like abcde-fghij."><Input id="code" name="code" autoComplete="one-time-code" inputMode="text" autoFocus required /></Field>
      </ActionForm>
      <form action={send} className="mt-4"><Button type="submit" variant="ghost" size="sm" disabled={pending}>Email me a code instead</Button></form>
      {mail?.message && <p role="status" className="mt-2 rounded-lg bg-ok-soft px-3 py-2 text-sm text-ok">{mail.message}</p>}
      {mail && !mail.ok && <p role="alert" className="mt-2 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{mail.error}</p>}
    </>
  )
}
