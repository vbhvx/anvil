'use server'
import { run, type ActionState } from '@/lib/server/actions'
import { actionAuth } from '@/lib/server/session'
import { resendVerification } from '@/modules/identity'

export async function resendBannerAction(): Promise<ActionState> {
  return run(async () => { const { user } = await actionAuth(); await resendVerification(user); return { ok: true, message: 'Sent: see /dev/mail.' } })
}
