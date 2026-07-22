'use server'
import { revalidatePath } from 'next/cache'
import { run, str, type ActionState } from '@/lib/server/actions'
import { actionTenant } from '@/lib/server/session'
import { updateProfile } from '@/modules/identity'

export async function profileAction(ws: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user } = await actionTenant(ws); await updateProfile(user.id, { name: str(fd, 'name'), company: str(fd, 'company'), roleTitle: str(fd, 'role') }); revalidatePath('/app', 'layout'); return { ok: true, message: 'Saved.' } })
}
