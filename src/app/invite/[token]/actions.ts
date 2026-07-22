'use server'
import { redirect } from 'next/navigation'
import { run, str, type ActionState } from '@/lib/server/actions'
import { actionAuth } from '@/lib/server/session'
import { acceptInvitation } from '@/modules/workspaces'

export async function acceptInviteAction(_: ActionState, fd: FormData) {
  return run(async () => {
    const { user } = await actionAuth()
    const slug = await acceptInvitation(user, str(fd, 'token'))
    redirect(`/app/${slug}/dev/dashboard`)
  })
}
