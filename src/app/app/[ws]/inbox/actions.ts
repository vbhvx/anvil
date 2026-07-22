'use server'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { run, str, type ActionState } from '@/lib/server/actions'
import { actionTenant } from '@/lib/server/session'
import { createThread, replyThread, setThreadStatus } from '@/modules/inbox'

export async function newThreadAction(ws: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); const id = await createThread(user.id, tenant.workspace.id, str(fd, 'subject'), str(fd, 'body')); redirect(`/app/${ws}/inbox/${id}`) })
}
export async function replyAction(ws: string, id: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await replyThread(user.id, tenant.workspace.id, id, str(fd, 'body')); revalidatePath(`/app/${ws}/inbox/${id}`); return { ok: true } })
}
export async function statusAction(ws: string, id: string, status: 'open' | 'closed', _: ActionState) {
  return run(async () => { const { user, tenant } = await actionTenant(ws); await setThreadStatus(user.id, tenant.workspace.id, id, status); revalidatePath(`/app/${ws}/inbox/${id}`) })
}
