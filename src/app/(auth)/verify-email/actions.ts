'use server'
import { run, type ActionState } from '@/lib/server/actions'
import { actionAuthPending } from '@/lib/server/session'
import { resendVerification } from '@/modules/identity'

export async function resendAction(): Promise<ActionState> {
  return run(async () => {
    const { user } = await actionAuthPending()
    await resendVerification(user)
    return { ok: true, message: 'Sent. Check the dev outbox at /dev/mail.' }
  })
}
