'use server'
import { redirect } from 'next/navigation'
import { run, type ActionState } from '@/lib/server/actions'
import { actionAuthPending } from '@/lib/server/session'
import { cancelAccountDeletion } from '@/modules/identity'

export async function cancelDeletionAction(): Promise<ActionState> {
  return run(async () => { const { user } = await actionAuthPending(); await cancelAccountDeletion(user); redirect('/app') })
}
