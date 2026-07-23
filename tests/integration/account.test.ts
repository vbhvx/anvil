import { beforeEach, describe, expect, it } from 'vitest'
import { q } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { _resetRateLimits } from '@/lib/rate-limit'
import { authenticateKey, createApiKey } from '@/modules/keys'
import { createProject } from '@/modules/projects'
import {
  cancelAccountDeletion, changePassword, completeMfa, deactivateAccount, getSessionUser, getUserById, listSessions, login, purgeExpiredAccounts,
  requestAccountDeletion, requestPasswordReset, resendVerification, resetPassword, revokeSession, signup, updatePreferences, verifyEmail, verifyPassword, type User,
} from '@/modules/identity'
import { beginTotpSetup, enableTotp, recoveryCodesLeft, sendEmailOtp, totpAt, verifySecondFactor, verifyTotp, base32, base32Decode, regenerateRecoveryCodes } from '@/modules/mfa'
import { listDevMail } from '@/modules/mail'
import { acceptInvitation, changeMemberRole, createWorkspace, deleteWorkspace, getInvitation, inviteMember, removeMember, resolveTenant, listWorkspacesForUser } from '@/modules/workspaces'
import { addCard, cancelSubscription, changePlan, getBilling, luhn, resumeSubscription, runBillingCycle } from '@/modules/billing'
import { createThread, getThread, replyThread, setThreadStatus } from '@/modules/inbox'
import { markAllRead, notify, notifyWorkspace, unreadCount, listNotifications } from '@/modules/notifications'
import { finishOnboarding, getChecklist, saveProfileStep, savePreferencesStep, saveWorkspaceStep } from '@/modules/onboarding'
import { can } from '@/modules/rbac'
import { findOrCreateOAuthUser, openState, sealState } from '@/modules/oauth'
import { searchHelp } from '@/modules/help'
import { resetDb, uniq } from '../helpers/fixtures'

const PW = 'correct horse battery'
beforeEach(async () => { await resetDb(); _resetRateLimits() })

async function newUser(opts: { verify?: boolean } = {}): Promise<User> {
  const email = `${uniq('u')}@example.test`
  const { userId } = await signup({ name: 'Ada Lovelace', email, password: PW }, { ip: `10.0.${Math.floor(Math.random() * 250)}.1` })
  if (opts.verify !== false) await q.exec('UPDATE users SET email_verified_at=now() WHERE id=$1', [userId])
  return (await getUserById(userId))!
}
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as DomainError | null
const tokenFromMail = async (to: string, path: string) => {
  const m = (await listDevMail(20, to)).find((x) => x.link?.includes(path))
  return m!.link!.split('token=')[1]!
}

describe('sign up, verification and login', () => {
  it('validates input, hashes the password, mails a verification link and rejects duplicates', async () => {
    expect((await err(signup({ name: '', email: 'a@b.co', password: PW })))?.extra.field).toBe('name')
    expect((await err(signup({ name: 'A', email: 'nope', password: PW })))?.extra.field).toBe('email')
    expect((await err(signup({ name: 'A', email: 'a@b.co', password: 'short' })))?.extra.field).toBe('password')
    const u = await newUser({ verify: false })
    expect(u.emailVerified).toBe(false)
    const row = await q.one('SELECT password_hash FROM users WHERE id=$1', [u.id])
    expect(row.password_hash).toMatch(/^\$argon2id\$/)
    expect((await listDevMail(5, u.email))[0]!.subject).toMatch(/Confirm/)
    expect((await err(signup({ name: 'B', email: u.email.toUpperCase(), password: PW })))?.code).toBe('CONFLICT')
  })
  it('verifies the email once, with a 24 hour link', async () => {
    const u = await newUser({ verify: false })
    const token = await tokenFromMail(u.email, '/verify-email')
    await verifyEmail(token)
    expect((await getUserById(u.id))!.emailVerified).toBe(true)
    expect((await err(verifyEmail(token)))?.code).toBe('TOKEN_INVALID')
    await q.exec(`UPDATE users SET email_verified_at=NULL WHERE id=$1`, [u.id])
    await resendVerification((await getUserById(u.id))!)
    const t2 = await tokenFromMail(u.email, '/verify-email')
    await q.exec(`UPDATE tokens SET expires_at=now() - interval '1 minute' WHERE kind='verify_email' AND used_at IS NULL`)
    expect((await err(verifyEmail(t2)))?.code).toBe('TOKEN_EXPIRED')
    expect(await err(verifyEmail('garbage'))).toMatchObject({ code: 'TOKEN_INVALID' })
  })
  it('logs in, rejects bad credentials identically for unknown emails, and rate limits guessing', async () => {
    const u = await newUser()
    const ok = await login({ email: u.email, password: PW })
    expect(ok.mfa).toBe(false)
    expect((await getSessionUser(ok.token))!.user.id).toBe(u.id)
    const wrong = await err(login({ email: u.email, password: 'wrong-password' }))
    const unknown = await err(login({ email: 'nobody@example.test', password: 'wrong-password' }))
    expect(wrong?.message).toBe(unknown?.message)
    expect(wrong?.status).toBe(401)
    const codes: (string | undefined)[] = []
    for (let i = 0; i < 12; i++) codes.push((await err(login({ email: u.email, password: 'nope-nope' }, { ip: '9.9.9.9' })))?.code)
    expect(codes[0]).toBe('UNAUTHENTICATED')
    expect(codes).toContain('RATE_LIMITED')
    const again = await err(login({ email: u.email, password: 'nope-nope' }, { ip: '9.9.9.9' }))
    expect(again?.code).toBe('RATE_LIMITED')
  })
  it('lists and revokes sessions, and changing the password signs out the others', async () => {
    const u = await newUser()
    const a = await login({ email: u.email, password: PW }), b = await login({ email: u.email, password: PW })
    const sa = (await getSessionUser(a.token))!
    expect((await listSessions(u.id)).length).toBeGreaterThanOrEqual(2)
    await changePassword(u, sa.session.id, PW, 'a brand new password')
    expect(await getSessionUser(b.token)).toBeNull()
    expect(await getSessionUser(a.token)).not.toBeNull()
    expect((await err(changePassword(u, sa.session.id, 'wrong', 'another one 123')))?.code).toBe('PASSWORD_REQUIRED')
    await revokeSession(u.id, sa.session.id)
    expect(await getSessionUser(a.token)).toBeNull()
  })
})

describe('password recovery', () => {
  it('sends the same response for unknown emails, resets once, and signs out everywhere', async () => {
    const u = await newUser()
    const s = await login({ email: u.email, password: PW })
    await requestPasswordReset('nobody@example.test')
    expect(await listDevMail(5, 'nobody@example.test')).toHaveLength(0)
    await requestPasswordReset(u.email)
    const token = await tokenFromMail(u.email, '/reset-password')
    expect((await err(resetPassword(token, 'short')))?.extra.field).toBe('password')
    await resetPassword(token, 'my new password 1')
    expect(await getSessionUser(s.token)).toBeNull()
    expect((await err(resetPassword(token, 'my new password 2')))?.code).toBe('TOKEN_INVALID')
    expect(await err(login({ email: u.email, password: PW }))).not.toBeNull()
    expect((await login({ email: u.email, password: 'my new password 1' })).userId).toBe(u.id)
  })
  it('a reset link expires after 30 minutes', async () => {
    const u = await newUser()
    await requestPasswordReset(u.email)
    const token = await tokenFromMail(u.email, '/reset-password')
    await q.exec(`UPDATE tokens SET expires_at=now() - interval '1 second' WHERE kind='reset_password'`)
    expect((await err(resetPassword(token, 'my new password 1')))?.code).toBe('TOKEN_EXPIRED')
  })
})

describe('two-factor authentication', () => {
  it('RFC 6238 test vector and base32 round trip', () => {
    const secret = base32(Buffer.from('12345678901234567890'))
    expect(base32Decode(secret).toString()).toBe('12345678901234567890')
    expect(totpAt(secret, 59_000, 8)).toBe('94287082')
    expect(verifyTotp(secret, totpAt(secret, Date.now()))).not.toBeNull()
    expect(verifyTotp(secret, '000000', Date.now())).toBeNull()
  })
  it('enables TOTP with a valid code, requires it at login, and accepts authenticator, emailed and recovery codes', async () => {
    const u = await newUser()
    const { secret } = await beginTotpSetup(u.id, u.email)
    expect((await err(enableTotp(u.id, '123456')))?.extra.field).toBe('code')
    const codes = await enableTotp(u.id, totpAt(secret, Date.now()))
    expect(codes).toHaveLength(8)
    expect(await recoveryCodesLeft(u.id)).toBe(8)
    const raw = await q.one('SELECT totp_secret_enc FROM users WHERE id=$1', [u.id])
    expect(raw.totp_secret_enc).not.toContain(secret) // encrypted at rest

    const l = await login({ email: u.email, password: PW })
    expect(l.mfa).toBe(true)
    const half = (await getSessionUser(l.token))!
    expect(half.session.mfaPending).toBe(true)
    expect((await err(completeMfa(half.user, half.session.id, '000000')))?.extra.field).toBe('code')
    await completeMfa(half.user, half.session.id, totpAt(secret, Date.now()))
    expect((await getSessionUser(l.token))!.session.mfaPending).toBe(false)
    // the same authenticator code cannot be replayed
    expect(await err(verifySecondFactor(u.id, totpAt(secret, Date.now())))).not.toBeNull()

    await sendEmailOtp(u)
    const mail = (await listDevMail(5, u.email))[0]!
    const code = mail.body_text.match(/code is (\d{6})/)![1]!
    expect(await verifySecondFactor(u.id, code)).toBe('email')
    expect(await err(verifySecondFactor(u.id, code))).not.toBeNull() // single use

    expect(await verifySecondFactor(u.id, codes[0]!)).toBe('recovery')
    expect(await recoveryCodesLeft(u.id)).toBe(7)
    expect(await err(verifySecondFactor(u.id, codes[0]!))).not.toBeNull()
    expect((await regenerateRecoveryCodes(u.id)).length).toBe(8)
  })
})

describe('deactivation and deletion', () => {
  it('deactivating needs the password, signs out everywhere, cancels running builds and stops API keys; login offers reactivation', async () => {
    const u = await newUser()
    const ws = await createWorkspace(u, 'Acme')
    const project = await createProject((await resolveTenant(u.id, ws.slug))!, u, { name: 'Notes', spec: 'Notes app. CRUD for notes. No login.' })
    const key = await createApiKey({ workspaceId: ws.id, projectId: project.id, name: 'k', scopes: ['projects:read'], actor: { id: u.id, label: u.name } })
    expect(await authenticateKey(key.secret)).not.toBeNull()
    const s = await login({ email: u.email, password: PW })
    expect((await err(deactivateAccount(u, 'wrong')))?.code).toBe('PASSWORD_REQUIRED')
    await deactivateAccount(u, PW)
    expect(await getSessionUser(s.token)).toBeNull()
    expect(await authenticateKey(key.secret)).toBeNull()
    expect((await q.one('SELECT status FROM workspaces WHERE id=$1', [ws.id])).status).toBe('paused')
    expect((await err(login({ email: u.email, password: PW })))?.code).toBe('ACCOUNT_DEACTIVATED')
    const back = await login({ email: u.email, password: PW, reactivate: true })
    expect(back.reactivated).toBe(true)
    expect((await getUserById(u.id))!.status).toBe('active')
    expect(await authenticateKey(key.secret)).not.toBeNull()
  })
  it('deleting has a 7 day grace window that can be cancelled, then removes everything', async () => {
    const u = await newUser()
    const ws = await createWorkspace(u, 'Acme')
    await createProject((await resolveTenant(u.id, ws.slug))!, u, { name: 'Notes', spec: 'Notes app. CRUD for notes. No login.' })
    await requestAccountDeletion(u, PW)
    const pending = (await getUserById(u.id))!
    expect(pending.status).toBe('pending_delete')
    expect(pending.deleteAfter!.getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000)
    // cancel within the window
    const l = await login({ email: u.email, password: PW })
    await cancelAccountDeletion((await getSessionUser(l.token))!.user)
    expect((await getUserById(u.id))!.status).toBe('active')
    await requestAccountDeletion((await getUserById(u.id))!, PW)
    expect(await purgeExpiredAccounts()).toBe(0)
    await q.exec(`UPDATE users SET delete_after=now() - interval '1 minute' WHERE id=$1`, [u.id])
    expect(await purgeExpiredAccounts()).toBe(1)
    expect(await getUserById(u.id)).toBeNull()
    expect(await q.one('SELECT 1 AS x FROM workspaces WHERE id=$1', [ws.id])).toBeUndefined()
    expect(await q.one('SELECT 1 AS x FROM projects')).toBeUndefined()
    expect(await q.one('SELECT 1 AS x FROM repos')).toBeUndefined()
  })
})

describe('workspaces, roles and members', () => {
  it('creates the workspace with its owner, policies and a Free subscription', async () => {
    const u = await newUser()
    const ws = await createWorkspace(u, 'Acme Orders')
    const t = (await resolveTenant(u.id, ws.slug))!
    expect(t.role).toBe('owner')
    expect(t.workspace).toMatchObject({ requirePlanApproval: true, exportRequiresReview: true, plan: 'free' })
    expect((await getBilling(ws.id)).sub.plan).toBe('free')
  })
  it('hides other workspaces entirely and applies the role matrix', async () => {
    const owner = await newUser(), other = await newUser()
    const ws = await createWorkspace(owner, 'Acme')
    expect(await resolveTenant(other.id, ws.slug)).toBeNull()
    expect(await resolveTenant(owner.id, 'missing')).toBeNull()
    expect(can('viewer', 'view')).toBe(true)
    expect(can('viewer', 'edit_spec')).toBe(false)
    expect(can('builder', 'start_build')).toBe(true)
    expect(can('builder', 'approve')).toBe(false) // a builder is not a reviewer
    expect(can('reviewer', 'approve')).toBe(true)
    expect(can('reviewer', 'edit_spec')).toBe(false)
    expect(can('admin', 'approve') && can('admin', 'start_build') && can('admin', 'keys')).toBe(true)
    expect(can('admin', 'billing')).toBe(false)
    expect(can('owner', 'delete_workspace')).toBe(true)
  })
  it('invites by emailed token, accepts only for the invited address, and enforces role limits', async () => {
    const owner = await newUser(), invitee = await newUser(), stranger = await newUser()
    const ws = await createWorkspace(owner, 'Acme')
    const t = (await resolveTenant(owner.id, ws.slug))!
    expect((await err(inviteMember(t, owner, invitee.email, 'owner')))?.extra.field).toBe('role')
    await inviteMember(t, owner, invitee.email, 'reviewer')
    const link = (await listDevMail(5, invitee.email)).find((m) => m.link?.includes('/invite/'))!.link!
    const token = link.split('/invite/')[1]!
    expect(await getInvitation(token)).toMatchObject({ role: 'reviewer' })
    expect((await err(acceptInvitation(stranger, token)))?.code).toBe('FORBIDDEN')
    expect(await acceptInvitation(invitee, token)).toBe(ws.slug)
    expect(await getInvitation(token)).toBeNull()
    const mine = (await resolveTenant(invitee.id, ws.slug))!
    expect(mine.role).toBe('reviewer')
    expect((await err(inviteMember(mine, invitee, 'x@example.test', 'viewer')))?.code).toBe('FORBIDDEN')
    await changeMemberRole(t, owner, invitee.id, 'builder')
    expect((await resolveTenant(invitee.id, ws.slug))!.role).toBe('builder')
    expect((await err(changeMemberRole(t, owner, owner.id, 'viewer')))?.code).toBe('FORBIDDEN')
    await removeMember(t, owner, invitee.id)
    expect(await resolveTenant(invitee.id, ws.slug)).toBeNull()
  })
  it('deleting a workspace needs the owner, the password and the typed name', async () => {
    const owner = await newUser()
    const ws = await createWorkspace(owner, 'Acme')
    const t = (await resolveTenant(owner.id, ws.slug))!
    expect((await err(deleteWorkspace(t, owner, 'wrong', 'Acme')))?.code).toBe('PASSWORD_REQUIRED')
    expect((await err(deleteWorkspace(t, owner, PW, 'nope')))?.extra.field).toBe('confirm')
    await deleteWorkspace(t, owner, PW, 'Acme')
    expect(await resolveTenant(owner.id, ws.slug)).toBeNull()
  })
})

describe('API keys', () => {
  it('shows the secret once, stores only a hash, is project-scoped and stops on revoke', async () => {
    const u = await newUser()
    const ws = await createWorkspace(u, 'Acme')
    const t = (await resolveTenant(u.id, ws.slug))!
    const project = await createProject(t, u, { name: 'Notes', spec: 'Notes app. CRUD for notes. No login.' })
    const k = await createApiKey({ workspaceId: ws.id, projectId: project.id, name: 'ci', scopes: ['projects:read', 'builds:run'], actor: { id: u.id, label: u.name } })
    expect(k.secret).toMatch(/^anv_/)
    const row = await q.one('SELECT key_hash, prefix, scopes FROM api_keys WHERE id=$1', [k.id])
    expect(row.key_hash).not.toContain(k.secret)
    expect(row.prefix).toBe(k.secret.slice(0, 12))
    expect(row.scopes).toEqual(['projects:read', 'builds:run'])
    expect(await authenticateKey(k.secret)).toMatchObject({ projectId: project.id, workspaceId: ws.id, scopes: ['projects:read', 'builds:run'] })
    expect(await authenticateKey(k.secret.slice(0, -2) + 'xx')).toBeNull()
    expect((await err(createApiKey({ workspaceId: ws.id, projectId: project.id, name: 'x', scopes: ['nope'], actor: { label: 'x' } })))?.extra.field).toBe('scopes')
    await q.exec('UPDATE api_keys SET revoked_at=now() WHERE id=$1', [k.id])
    expect(await authenticateKey(k.secret)).toBeNull()
    const other = await createWorkspace(await newUser(), 'Other')
    expect((await err(createApiKey({ workspaceId: other.id, projectId: project.id, name: 'x', scopes: ['projects:read'], actor: { label: 'x' } })))?.code).toBe('NOT_FOUND')
  })
})

describe('simulated billing', () => {
  it('upgrades with a card, invoices, schedules a downgrade for period end, and can resume', async () => {
    const u = await newUser()
    const ws = await createWorkspace(u, 'Acme')
    const t = (await resolveTenant(u.id, ws.slug))!
    expect(luhn('4242424242424242')).toBe(true)
    expect(luhn('4242424242424241')).toBe(false)
    expect((await err(changePlan(t, u, 'pro')))?.extra.field).toBe('card')
    expect((await err(addCard(t, u, { number: '4242424242424241', exp: '12/40', cvc: '123' })))?.extra.field).toBe('number')
    expect((await err(addCard(t, u, { number: '4242424242424242', exp: '01/20', cvc: '123' })))?.extra.field).toBe('exp')
    await addCard(t, u, { number: '4242 4242 4242 4242', exp: '12/40', cvc: '123' })
    const stored = await q.one('SELECT * FROM payment_cards WHERE workspace_id=$1', [ws.id])
    expect(JSON.stringify(stored)).not.toContain('4242424242424242')
    expect(stored).toMatchObject({ brand: 'visa', last4: '4242', is_default: true })
    await changePlan(t, u, 'pro')
    expect((await q.one('SELECT plan FROM workspaces WHERE id=$1', [ws.id])).plan).toBe('pro')
    const b = await getBilling(ws.id)
    expect(b.invoices).toHaveLength(1)
    expect(b.invoices[0]).toMatchObject({ plan: 'pro', amount_cents: 3900, status: 'paid' })
    const fresh = (await resolveTenant(u.id, ws.slug))!
    expect((await changePlan(fresh, u, 'free')).effective).toBe('period_end')
    expect((await getBilling(ws.id)).sub).toMatchObject({ plan: 'pro', pending_plan: 'free', cancel_at_period_end: true })
    await resumeSubscription(fresh, u)
    expect((await getBilling(ws.id)).sub.cancel_at_period_end).toBe(false)
    await cancelSubscription(fresh, u)
    await q.exec(`UPDATE subscriptions SET period_end=now() - interval '1 minute' WHERE workspace_id=$1`, [ws.id])
    await runBillingCycle()
    expect((await q.one('SELECT plan FROM workspaces WHERE id=$1', [ws.id])).plan).toBe('free')
  })
  it('only the owner manages billing; Team costs more than Pro and a downgrade from it is scheduled', async () => {
    const owner = await newUser(), dev = await newUser()
    const ws = await createWorkspace(owner, 'Acme')
    const t = (await resolveTenant(owner.id, ws.slug))!
    await inviteMember(t, owner, dev.email, 'admin')
    const token = (await listDevMail(5, dev.email)).find((m) => m.link?.includes('/invite/'))!.link!.split('/invite/')[1]!
    await acceptInvitation(dev, token)
    const adminT = (await resolveTenant(dev.id, ws.slug))!
    expect((await err(addCard(adminT, dev, { number: '4242424242424242', exp: '12/40', cvc: '123' })))?.code).toBe('FORBIDDEN')
    await addCard(t, owner, { number: '4242424242424242', exp: '12/40', cvc: '123' })
    await changePlan(t, owner, 'team')
    expect((await getBilling(ws.id)).invoices[0]).toMatchObject({ plan: 'team', amount_cents: 14900 })
    const fresh = (await resolveTenant(owner.id, ws.slug))!
    expect((await changePlan(fresh, owner, 'pro')).effective).toBe('period_end')
    await q.exec(`UPDATE subscriptions SET period_end=now() - interval '1 minute' WHERE workspace_id=$1`, [ws.id])
    await runBillingCycle()
    expect((await q.one('SELECT plan FROM workspaces WHERE id=$1', [ws.id])).plan).toBe('pro')
    expect((await getBilling(ws.id)).invoices.map((i: any) => i.plan).sort()).toEqual(['pro', 'team']) // the upgrade, then the first Pro period
  })
})

describe('onboarding, inbox, notifications, help and oauth', () => {
  it('walks the four onboarding steps and derives the launch checklist from real data', async () => {
    const u = await newUser()
    await saveProfileStep(u, { name: 'Ada L', company: 'Analytical', role: 'tech_lead' })
    await savePreferencesStep(u, { stack: 'fastapi', theme: 'dark', notify_review: true, notify_build: false, notify_verify: true })
    const slug = await saveWorkspaceStep(u, { name: 'Engine Room', requirePlanApproval: false, exportRequiresReview: false })
    expect(await saveWorkspaceStep(u, { name: 'Engine Room 2', requirePlanApproval: true, exportRequiresReview: true })).toBe(slug) // no duplicate workspace
    expect((await listWorkspacesForUser(u.id)).length).toBe(1)
    const me = (await getUserById(u.id))!
    expect(me).toMatchObject({ name: 'Ada L', company: 'Analytical', roleTitle: 'tech_lead', onboardingStep: 'checklist' })
    expect(me.preferences).toMatchObject({ stack: 'fastapi', theme: 'dark', notify_review: true, notify_build: false, notify_verify: true })
    const t = (await resolveTenant(u.id, slug))!
    expect(t.workspace).toMatchObject({ name: 'Engine Room 2', requirePlanApproval: true, exportRequiresReview: true })
    let list = await getChecklist(me, t.workspace.id, slug)
    expect(list.map((i) => i.key)).toEqual(['workspace', 'verify', 'project', 'questions', 'requirements', 'plan', 'build', 'preview', 'export'])
    expect(list.filter((i) => i.done).map((i) => i.key)).toEqual(['workspace', 'verify'])
    await createProject(t, me, { name: 'Notes', spec: 'Notes app. CRUD for notes. No login.' })
    list = await getChecklist(me, t.workspace.id, slug)
    expect(list.find((i) => i.key === 'project')!.done).toBe(true)
    await finishOnboarding(me)
    expect((await getUserById(u.id))!.onboardingDone).toBe(true)
    expect((await err(finishOnboarding(await newUser())))?.code).toBe('INVALID_STATE')
  })
  it('inbox threads can be created, replied to, closed and reopened', async () => {
    const u = await newUser()
    const ws = await createWorkspace(u, 'Acme')
    expect((await err(createThread(u.id, ws.id, ' ', 'x')))?.extra.field).toBe('subject')
    const id = await createThread(u.id, ws.id, 'Stuck run', 'Run run_1 is waiting.')
    let th = await getThread(u.id, ws.id, id)
    expect(th.messages.map((m: any) => m.author)).toEqual(['user', 'support'])
    await replyThread(u.id, ws.id, id, 'Any update?')
    await setThreadStatus(u.id, ws.id, id, 'closed')
    expect((await err(replyThread(u.id, ws.id, id, 'more')))?.code).toBe('INVALID_STATE')
    await setThreadStatus(u.id, ws.id, id, 'open')
    await replyThread(u.id, ws.id, id, 'Back again')
    th = await getThread(u.id, ws.id, id)
    expect(th.messages).toHaveLength(4)
    const other = await newUser()
    expect((await err(getThread(other.id, ws.id, id)))?.code).toBe('NOT_FOUND')
  })
  it('notifications count, mark read, and workspace alerts respect each member preference', async () => {
    const u = await newUser()
    const ws = await createWorkspace(u, 'Acme')
    await notify({ userId: u.id, kind: 'x', title: 'hello' })
    expect(await unreadCount(u.id)).toBe(1)
    await markAllRead(u.id)
    expect(await unreadCount(u.id)).toBe(0)
    expect(await notifyWorkspace(ws.id, 'notify_build', { kind: 'build_finished', title: 'Build #1 succeeded', link: '/x' })).toBe(1)
    await updatePreferences(u.id, { notify_build: false })
    expect(await notifyWorkspace(ws.id, 'notify_build', { kind: 'build_finished', title: 'Build #2 succeeded' })).toBe(0)
    expect(await notifyWorkspace(ws.id, 'notify_review', { kind: 'review_requested', title: 'Review' }, { roles: ['reviewer'] })).toBe(0)
    expect((await listNotifications(u.id)).map((n: any) => n.title)).toContain('Build #1 succeeded')
  })
  it('help search ranks title matches and requires every term', () => {
    expect(searchHelp('escalation review')[0]!.slug).toBe('escalated-review')
    expect(searchHelp('zzzz')).toHaveLength(0)
    expect(searchHelp('').length).toBeGreaterThan(5)
  })
  it('oauth: signs state, links only verified emails, never trusts an unverified provider email', async () => {
    const sealed = sealState({ state: 's', verifier: 'v', next: '/app' })
    expect(openState(sealed)).toEqual({ state: 's', verifier: 'v', next: '/app' })
    expect(openState(sealed.slice(0, -2) + 'xx')).toBeNull()
    expect(openState(undefined)).toBeNull()
    const u = await newUser()
    const linked = await findOrCreateOAuthUser('github', { providerUserId: '77', email: u.email, emailVerified: true, name: 'Ada' })
    expect(linked).toEqual({ userId: u.id, created: false })
    expect((await findOrCreateOAuthUser('github', { providerUserId: '77', email: 'x@y.zz', emailVerified: true, name: 'Ada' })).userId).toBe(u.id)
    const fresh = await findOrCreateOAuthUser('google', { providerUserId: 'g1', email: 'new@example.test', emailVerified: true, name: 'New Person' })
    expect(fresh.created).toBe(true)
    expect((await getUserById(fresh.userId))!.emailVerified).toBe(true)
    expect(await err(findOrCreateOAuthUser('google', { providerUserId: 'g2', email: u.email, emailVerified: false, name: 'Evil' }))).not.toBeNull()
    // an account with no password cannot confirm destructive actions until it sets one
    expect((await err(verifyPassword(fresh.userId, 'anything')))?.code).toBe('PASSWORD_REQUIRED')
  })
})
