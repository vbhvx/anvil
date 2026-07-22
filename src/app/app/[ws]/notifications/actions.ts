'use server'
import { revalidatePath } from 'next/cache'
import { run, type ActionState } from '@/lib/server/actions'
import { actionAuth } from '@/lib/server/session'
import { markAllRead } from '@/modules/notifications'

export async function markAllReadAction(): Promise<ActionState> {
  return run(async () => { const { user } = await actionAuth(); await markAllRead(user.id); revalidatePath('/app', 'layout') })
}
