'use server'
import { run, str, type ActionState } from '@/lib/server/actions'
import { getRequestMeta } from '@/lib/server/session'
import { requestPasswordReset } from '@/modules/identity'

export async function forgotAction(_: ActionState, fd: FormData) {
  return run(async () => {
    await requestPasswordReset(str(fd, 'email'), await getRequestMeta())
    return { ok: true, message: 'If that address has an account, a reset link is on its way. It works for 30 minutes.' }
  })
}
