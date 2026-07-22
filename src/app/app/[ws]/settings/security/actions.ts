'use server'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { run, str, raw, type ActionState } from '@/lib/server/actions'
import { actionTenant, actionAuth, clearSessionCookie } from '@/lib/server/session'
import { DomainError } from '@/lib/errors'
import { beginTotpSetup, disableTotp, enableTotp, regenerateRecoveryCodes } from '@/modules/mfa'
import { changePassword, deactivateAccount, requestAccountDeletion, requireVerified, revokeAllSessions, revokeSession, setInitialPassword, verifyPassword } from '@/modules/identity'
import { createApiKey, revokeApiKey } from '@/modules/keys'
import { connectGithub, disconnectGithub } from '@/modules/exports'

const refresh = (ws: string) => revalidatePath(`/app/${ws}/settings/security`)

export async function beginTotpAction(ws: string, _: ActionState) { return run(async () => { const { user } = await actionTenant(ws); await beginTotpSetup(user.id, user.email); refresh(ws) }) }
export async function enableTotpAction(ws: string, _: ActionState, fd: FormData) { return run(async () => { const { user } = await actionTenant(ws); const codes = await enableTotp(user.id, str(fd, 'code')); refresh(ws); return { ok: true, message: 'Two-factor authentication is on. Save these recovery codes now: each works once and they are not shown again.', data: { codes } } }) }
export async function disableTotpAction(ws: string, _: ActionState, fd: FormData) { return run(async () => { const { user } = await actionTenant(ws); await verifyPassword(user.id, raw(fd, 'password')); await disableTotp(user.id); refresh(ws); return { ok: true, message: 'Two-factor authentication is off.' } }) }
export async function recoveryAction(ws: string, _: ActionState, fd: FormData) { return run(async () => { const { user } = await actionTenant(ws); await verifyPassword(user.id, raw(fd, 'password')); const codes = await regenerateRecoveryCodes(user.id); refresh(ws); return { ok: true, message: 'New recovery codes. The old ones no longer work.', data: { codes } } }) }
export async function passwordAction(ws: string, _: ActionState, fd: FormData) {
  return run(async () => { const { user, session } = await actionTenant(ws); await changePassword(user, session.id, raw(fd, 'current'), raw(fd, 'next')); return { ok: true, message: 'Password changed. Your other sessions were signed out.' } })
}
export async function setPasswordAction(ws: string, _: ActionState, fd: FormData) { return run(async () => { const { user } = await actionTenant(ws); await setInitialPassword(user, raw(fd, 'next')); refresh(ws); return { ok: true, message: 'Password set.' } }) }
export async function revokeSessionAction(ws: string, id: string, _: ActionState) { return run(async () => { const { user } = await actionTenant(ws); await revokeSession(user.id, id); refresh(ws) }) }
export async function revokeOthersAction(ws: string, _: ActionState) { return run(async () => { const { user, session } = await actionTenant(ws); await revokeAllSessions(user.id, session.id); refresh(ws); return { ok: true, message: 'Signed out everywhere else.' } }) }
export async function createKeyAction(ws: string, _: ActionState, fd: FormData) {
  return run(async () => {
    const { user, tenant } = await actionTenant(ws)
    if (!tenant.can('keys')) throw new DomainError('FORBIDDEN', 'Only admins and owners can create API keys.')
    requireVerified(user, 'create API keys')
    await verifyPassword(user.id, raw(fd, 'password'))
    const k = await createApiKey({ workspaceId: tenant.workspace.id, projectId: str(fd, 'project'), name: str(fd, 'name'), scopes: fd.getAll('scope').map(String), actor: { id: user.id, label: user.name } })
    refresh(ws)
    return { ok: true, message: 'Key created. Copy it now: it is shown once and only a hash is stored.', data: { secret: k.secret } }
  })
}
export async function connectGithubAction(ws: string, _: ActionState, fd: FormData) { return run(async () => { const { user, tenant } = await actionTenant(ws); await connectGithub(tenant, user, str(fd, 'login'), raw(fd, 'password')); refresh(ws); return { ok: true, message: 'GitHub export connected (simulated).' } }) }
export async function disconnectGithubAction(ws: string, _: ActionState) { return run(async () => { const { user, tenant } = await actionTenant(ws); await disconnectGithub(tenant, user); refresh(ws) }) }
export async function revokeKeyAction(ws: string, id: string, _: ActionState) { return run(async () => { const { user, tenant } = await actionTenant(ws); if (!tenant.can('keys')) throw new DomainError('FORBIDDEN', 'Only admins and owners can revoke keys.'); await revokeApiKey(tenant.workspace.id, id, { id: user.id, label: user.name }); refresh(ws) }) }
export async function deactivateAction(_: ActionState, fd: FormData) { return run(async () => { const { user } = await actionAuth(); await deactivateAccount(user, raw(fd, 'password')); await clearSessionCookie(); redirect('/login') }) }
export async function deleteAccountAction(_: ActionState, fd: FormData) { return run(async () => { const { user } = await actionAuth(); await requestAccountDeletion(user, raw(fd, 'password')); await clearSessionCookie(); redirect('/login') }) }
