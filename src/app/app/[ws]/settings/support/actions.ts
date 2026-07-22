'use server'
import { redirect } from 'next/navigation'
import { run, str, type ActionState } from '@/lib/server/actions'
import { actionTenant } from '@/lib/server/session'
import { createThread } from '@/modules/inbox'

export async function ticketAction(ws: string, _: ActionState, fd: FormData) {
  return run(async () => {
    const { user, tenant } = await actionTenant(ws)
    const kind = str(fd, 'kind') === 'chat' ? 'Chat request' : 'Support ticket'
    const id = await createThread(user.id, tenant.workspace.id, `${kind}: ${str(fd, 'subject')}`, str(fd, 'body'))
    redirect(`/app/${ws}/inbox/${id}`)
  })
}
