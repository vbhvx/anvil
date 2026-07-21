'use server'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { run, str, raw, type ActionState } from '@/lib/server/actions'
import { getRequestMeta, setSessionCookie } from '@/lib/server/session'
import { signup } from '@/modules/identity'

export async function signupAction(_: ActionState, fd: FormData) {
  return run(async () => {
    const meta = await getRequestMeta()
    const { sessionToken } = await signup({ name: str(fd, 'name'), email: str(fd, 'email'), password: raw(fd, 'password'), plan: str(fd, 'plan') || null }, meta)
    await setSessionCookie(sessionToken)
    const sample = str(fd, 'sample')
    if (/^[a-z-]{3,30}$/.test(sample)) (await cookies()).set('anvil_sample', sample, { path: '/', maxAge: 86_400, sameSite: 'lax' })
    redirect('/verify-email')
  })
}
