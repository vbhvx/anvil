'use server'
import { redirect } from 'next/navigation'
import { run, str, type ActionState } from '@/lib/server/actions'
import { actionAuthPending, applyTheme, homeFor, safeNext } from '@/lib/server/session'
import { completeMfa, sendLoginEmailCode } from '@/modules/identity'

export async function verifyOtpAction(_: ActionState, fd: FormData) {
  return run(async () => {
    const { user, session } = await actionAuthPending()
    await completeMfa(user, session.id, str(fd, 'code'))
    await applyTheme(user)
    const next = safeNext(str(fd, 'next'), '')
    redirect(user.onboardingDone && next ? next : await homeFor(user))
  })
}

export async function emailCodeAction(): Promise<ActionState> {
  return run(async () => {
    const { user } = await actionAuthPending()
    await sendLoginEmailCode(user)
    return { ok: true, message: 'We emailed you a 6-digit code. It works for 10 minutes.' }
  })
}
