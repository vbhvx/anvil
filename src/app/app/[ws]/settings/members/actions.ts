'use server'
import { revalidatePath } from 'next/cache'
import { run, str, type ActionState } from '@/lib/server/actions'
import { actionTenant } from '@/lib/server/session'
import { changeMemberRole, inviteMember, removeMember, revokeInvitation } from '@/modules/workspaces'

const done = (ws: string, message: string): ActionState => { revalidatePath(`/app/${ws}/settings/members`); return { ok: true, message } }
export async function inviteAction(ws: string, _: ActionState, fd: FormData) { return run(async () => { const { user, tenant } = await actionTenant(ws); await inviteMember(tenant, user, str(fd, 'email'), str(fd, 'role')); return done(ws, 'Invitation sent. In this build it lands in /dev/mail.') }) }
export async function roleAction(ws: string, userId: string, _: ActionState, fd: FormData) { return run(async () => { const { user, tenant } = await actionTenant(ws); await changeMemberRole(tenant, user, userId, str(fd, 'role')); return done(ws, 'Role changed.') }) }
export async function removeAction(ws: string, userId: string, _: ActionState) { return run(async () => { const { user, tenant } = await actionTenant(ws); await removeMember(tenant, user, userId); return done(ws, 'Removed.') }) }
export async function revokeInviteAction(ws: string, id: string, _: ActionState) { return run(async () => { const { tenant } = await actionTenant(ws); await revokeInvitation(tenant, id); return done(ws, 'Invitation revoked.') }) }
