'use server'
import { redirect } from 'next/navigation'
import { run, str, raw, type ActionState } from '@/lib/server/actions'
import { applyTheme, getRequestMeta, homeFor, safeNext, setSessionCookie } from '@/lib/server/session'
import { getUserById, login } from '@/modules/identity'

export async function loginAction(_: ActionState, fd: FormData) {
  return run(async () => {
    const meta = await getRequestMeta()
    const r = await login({ email: str(fd, 'email'), password: raw(fd, 'password'), reactivate: fd.get('reactivate') === '1' }, meta)
    await setSessionCookie(r.token)
    const next = safeNext(str(fd, 'next'), '')
    if (r.mfa) redirect(`/otp${next ? `?next=${encodeURIComponent(next)}` : ''}`)
    const user = (await getUserById(r.userId))!
    await applyTheme(user)
    // Back to the page first requested; otherwise the last workspace dashboard, or onboarding when unfinished.
    redirect(user.onboardingDone && next ? next : await homeFor(user))
  })
}
