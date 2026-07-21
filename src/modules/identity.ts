import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2'
import { q, withTx } from '@/lib/db'
import { hashToken, randomToken } from '@/lib/crypto'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import { enforceRateLimit } from '@/lib/rate-limit'
import { appUrl, sendMail } from './mail'
import { sendEmailOtp, verifySecondFactor } from './mfa'
import { checkBreached } from '@/lib/breached'

export interface Preferences { theme: 'system' | 'light' | 'dark'; language: string; timezone: string; stack: 'next_ts' | 'fastapi'; notify_review: boolean; notify_build: boolean; notify_verify: boolean }

export interface User {
  id: string
  email: string
  name: string
  emailVerified: boolean
  status: 'active' | 'deactivated' | 'pending_delete'
  deleteAfter: Date | null
  onboardingDone: boolean
  onboardingStep: string
  company: string
  roleTitle: 'founder' | 'tech_lead' | 'developer' | 'other'
  preferences: Preferences
  totpEnabled: boolean
  lastWorkspaceId: string | null
  planIntent: string | null
  checklist: Record<string, boolean>
  hasPassword: boolean
  createdAt: Date
}

const toUser = (r: any): User => ({
  id: r.id, email: r.email, name: r.name, emailVerified: Boolean(r.email_verified_at), status: r.status, deleteAfter: r.delete_after,
  onboardingDone: r.onboarding_done, onboardingStep: r.onboarding_step, company: r.company, roleTitle: r.role_title,
  preferences: { theme: 'system', language: 'en', timezone: 'UTC', stack: 'next_ts', notify_review: true, notify_build: true, notify_verify: true, ...r.preferences },
  totpEnabled: r.totp_enabled, lastWorkspaceId: r.last_workspace_id, planIntent: r.plan_intent, checklist: r.checklist ?? {},
  hasPassword: Boolean(r.password_hash), createdAt: r.created_at,
})

export interface RequestMeta { ip?: string; userAgent?: string }

export const normalizeEmail = (e: string) => e.trim().toLowerCase()
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const MIN_PASSWORD = 12

export function validatePassword(pw: string) {
  if (pw.length < MIN_PASSWORD) throw new DomainError('VALIDATION', `Use at least ${MIN_PASSWORD} characters.`, { field: 'password' })
  if (pw.length > 200) throw new DomainError('VALIDATION', 'That password is too long (200 characters max).', { field: 'password' })
  const bad = checkBreached(pw)
  if (bad) throw new DomainError('VALIDATION', bad, { field: 'password' })
}

const hashPassword = (pw: string) => argonHash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 })
let dummyHash: Promise<string> | undefined
/** Verify against a throwaway hash when the account does not exist, so response time does not reveal which emails are registered. */
async function checkPassword(stored: string | null, pw: string): Promise<boolean> {
  if (!stored) { dummyHash ??= hashPassword('not-a-real-password'); await argonVerify(await dummyHash, pw).catch(() => false); return false }
  return argonVerify(stored, pw).catch(() => false)
}

export async function getUserById(id: string): Promise<User | null> {
  const r = await q.one('SELECT * FROM users WHERE id=$1', [id])
  return r ? toUser(r) : null
}

export async function signup(input: { name: string; email: string; password: string; plan?: string | null }, meta: RequestMeta = {}) {
  const email = normalizeEmail(input.email)
  const name = input.name.trim()
  if (!name || name.length > 100) throw new DomainError('VALIDATION', 'Enter your name.', { field: 'name' })
  if (!EMAIL_RE.test(email) || email.length > 200) throw new DomainError('VALIDATION', 'Enter a valid work email.', { field: 'email' })
  validatePassword(input.password)
  enforceRateLimit('signup', meta.ip ?? 'anon', 20, 3600)
  const id = newId('usr')
  const ph = await hashPassword(input.password)
  const plan = input.plan === 'pro' || input.plan === 'free' ? input.plan : null
  const exists = await q.one('SELECT 1 AS x FROM users WHERE lower(email)=$1', [email])
  if (exists) throw new DomainError('CONFLICT', 'An account with this email already exists. Log in instead.', { field: 'email' })
  try {
    await q.exec('INSERT INTO users (id, email, name, password_hash, plan_intent) VALUES ($1,$2,$3,$4,$5)', [id, email, name, ph, plan])
  } catch (e: any) {
    if (e?.code === '23505') throw new DomainError('CONFLICT', 'An account with this email already exists. Log in instead.', { field: 'email' })
    throw e
  }
  await sendVerification({ id, email, name })
  const sess = await createSession(id, meta)
  return { userId: id, sessionToken: sess.token }
}

// ---- sessions ---------------------------------------------------------------------------------------------

const SESSION_DAYS = 30

export async function createSession(userId: string, meta: RequestMeta = {}, opts: { mfaPending?: boolean } = {}) {
  const token = randomToken(32)
  await q.exec(
    `INSERT INTO sessions (id, user_id, token_hash, mfa_pending, ip, user_agent, expires_at) VALUES ($1,$2,$3,$4,$5,$6, now() + ($7 || ' days')::interval)`,
    [newId('ses'), userId, hashToken(token), Boolean(opts.mfaPending), meta.ip ?? null, (meta.userAgent ?? '').slice(0, 300) || null, String(SESSION_DAYS)],
  )
  return { token }
}

export interface SessionInfo { id: string; mfaPending: boolean; createdAt: Date; ip: string | null; userAgent: string | null }

/** Look up a session by cookie token, slide its expiry (at most once a minute) and return the user. */
export async function getSessionUser(token: string | undefined): Promise<{ user: User; session: SessionInfo } | null> {
  if (!token || token.length > 200) return null
  const r = await q.one(
    `SELECT s.id AS sid, s.mfa_pending, s.created_at AS s_created, s.ip, s.user_agent, s.last_seen_at, u.*
       FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [hashToken(token)],
  )
  if (!r) return null
  if (Date.now() - new Date(r.last_seen_at).getTime() > 60_000) {
    void q.exec(`UPDATE sessions SET last_seen_at=now(), expires_at = now() + ($2 || ' days')::interval WHERE id=$1`, [r.sid, String(SESSION_DAYS)]).catch(() => {})
  }
  return { user: toUser(r), session: { id: r.sid, mfaPending: r.mfa_pending, createdAt: r.s_created, ip: r.ip, userAgent: r.user_agent } }
}

export async function revokeSessionByToken(token: string) {
  await q.exec('UPDATE sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [hashToken(token)])
}
export async function revokeAllSessions(userId: string, exceptSessionId?: string) {
  await q.exec('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL AND ($2::text IS NULL OR id <> $2)', [userId, exceptSessionId ?? null])
}
export async function listSessions(userId: string) {
  return q.rows(`SELECT id, ip, user_agent, created_at, last_seen_at FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at > now() AND mfa_pending=false ORDER BY last_seen_at DESC`, [userId])
}
export async function revokeSession(userId: string, sessionId: string) {
  const r = await q.one('UPDATE sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id', [sessionId, userId])
  if (!r) throw new DomainError('NOT_FOUND', 'Session not found.')
}

// ---- login ------------------------------------------------------------------------------------------------

export type LoginResult = { userId: string; token: string; mfa: boolean; reactivated: boolean }

export async function login(input: { email: string; password: string; reactivate?: boolean }, meta: RequestMeta = {}): Promise<LoginResult> {
  const email = normalizeEmail(input.email)
  enforceRateLimit('login-ip', meta.ip ?? 'anon', 30, 900)
  enforceRateLimit('login-email', email, 10, 900)
  const row = await q.one('SELECT * FROM users WHERE lower(email)=$1', [email])
  const ok = await checkPassword(row?.password_hash ?? null, input.password)
  if (!row || !ok) throw new DomainError('UNAUTHENTICATED', 'Email or password is not right.', { field: 'password' })
  let reactivated = false
  if (row.status === 'deactivated') {
    if (!input.reactivate) throw new DomainError('ACCOUNT_DEACTIVATED', 'This account is deactivated. You can reactivate it now.', { field: 'email' })
    await reactivateAccount(row.id)
    reactivated = true
  }
  const mfa = Boolean(row.totp_enabled)
  const s = await createSession(row.id, meta, { mfaPending: mfa })
  return { userId: row.id, token: s.token, mfa, reactivated }
}

/** Second step of login. `sessionId` belongs to the half-open session. */
export async function completeMfa(user: User, sessionId: string, code: string) {
  enforceRateLimit('otp', user.id, 10, 900)
  await verifySecondFactor(user.id, code)
  await q.exec('UPDATE sessions SET mfa_pending=false WHERE id=$1 AND user_id=$2', [sessionId, user.id])
}
export async function sendLoginEmailCode(user: User) { await sendEmailOtp(user) }

// ---- email verification ----------------------------------------------------------------------------------

export async function sendVerification(user: { id: string; email: string; name?: string }) {
  const raw = randomToken(32)
  await q.exec(`UPDATE tokens SET used_at=now() WHERE user_id=$1 AND kind='verify_email' AND used_at IS NULL`, [user.id])
  await q.exec(`INSERT INTO tokens (id, user_id, kind, token_hash, expires_at) VALUES ($1,$2,'verify_email',$3, now() + interval '24 hours')`, [newId('tok'), user.id, hashToken(raw)])
  const link = appUrl(`/verify-email?token=${raw}`)
  await sendMail({ to: user.email, subject: 'Confirm your email for Anvil', text: `Hi${user.name ? ` ${user.name}` : ''},\n\nConfirm your email to open your workspace:\n${link}\n\nThe link works for 24 hours.`, link })
}

export async function resendVerification(user: User) {
  if (user.emailVerified) throw new DomainError('CONFLICT', 'Your email is already verified.')
  enforceRateLimit('resend-verify', user.id, 3, 600)
  await sendVerification(user)
}

export async function verifyEmail(token: string): Promise<{ userId: string }> {
  const row = await q.one(`SELECT id, user_id, expires_at, used_at FROM tokens WHERE token_hash=$1 AND kind='verify_email'`, [hashToken(token)])
  if (!row || row.used_at) throw new DomainError('TOKEN_INVALID', 'This verification link is not valid. Request a new one.')
  if (new Date(row.expires_at) < new Date()) throw new DomainError('TOKEN_EXPIRED', 'This verification link has expired. Request a new one.')
  await q.exec('UPDATE tokens SET used_at=now() WHERE id=$1', [row.id])
  await q.exec('UPDATE users SET email_verified_at=COALESCE(email_verified_at, now()) WHERE id=$1', [row.user_id])
  return { userId: row.user_id }
}

export function requireVerified(user: User, what = 'do that') {
  if (!user.emailVerified) throw new DomainError('EMAIL_NOT_VERIFIED', `Verify your email to ${what}. We sent a link when you signed up; the banner at the top can send another.`)
}

// ---- password recovery -----------------------------------------------------------------------------------

export async function requestPasswordReset(emailRaw: string, meta: RequestMeta = {}) {
  const email = normalizeEmail(emailRaw)
  enforceRateLimit('forgot-ip', meta.ip ?? 'anon', 10, 3600)
  enforceRateLimit('forgot-email', email, 3, 3600)
  const u = await q.one(`SELECT id, email FROM users WHERE lower(email)=$1 AND status<>'pending_delete'`, [email])
  if (!u) return // same response either way: the form never reveals whether an address is registered
  const raw = randomToken(32)
  await q.exec(`UPDATE tokens SET used_at=now() WHERE user_id=$1 AND kind='reset_password' AND used_at IS NULL`, [u.id])
  await q.exec(`INSERT INTO tokens (id, user_id, kind, token_hash, expires_at) VALUES ($1,$2,'reset_password',$3, now() + interval '15 minutes')`, [newId('tok'), u.id, hashToken(raw)])
  const link = appUrl(`/reset-password?token=${raw}`)
  await sendMail({ to: u.email, subject: 'Reset your Anvil password', text: `Use this link to set a new password. It works once and expires in 15 minutes:\n${link}\n\nIf you did not ask for this, ignore this email.`, link })
}

export async function resetPassword(token: string, password: string) {
  validatePassword(password)
  const row = await q.one(`SELECT id, user_id, expires_at, used_at FROM tokens WHERE token_hash=$1 AND kind='reset_password'`, [hashToken(token)])
  if (!row || row.used_at) throw new DomainError('TOKEN_INVALID', 'This reset link is not valid. Request a new one.')
  if (new Date(row.expires_at) < new Date()) throw new DomainError('TOKEN_EXPIRED', 'This reset link has expired. Request a new one.')
  const ph = await hashPassword(password)
  await withTx(async (tx) => {
    const used = await tx.one('UPDATE tokens SET used_at=now() WHERE id=$1 AND used_at IS NULL RETURNING id', [row.id])
    if (!used) throw new DomainError('TOKEN_INVALID', 'This reset link has already been used.')
    await tx.query('UPDATE users SET password_hash=$2 WHERE id=$1', [row.user_id, ph])
    await tx.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [row.user_id])
  })
}

export async function verifyPassword(userId: string, password: string): Promise<void> {
  enforceRateLimit('confirm-password', userId, 10, 900)
  const r = await q.one('SELECT password_hash FROM users WHERE id=$1', [userId])
  if (!r?.password_hash) throw new DomainError('PASSWORD_REQUIRED', 'Set a password in Security first: destructive actions ask for it.', { field: 'password' })
  if (!(await checkPassword(r?.password_hash ?? null, password))) throw new DomainError('PASSWORD_REQUIRED', 'That password is not right.', { field: 'password' })
}

/** For accounts created through Google or GitHub, which start without a password. */
export async function setInitialPassword(user: User, password: string) {
  validatePassword(password)
  const r = await q.one('UPDATE users SET password_hash=$2 WHERE id=$1 AND password_hash IS NULL RETURNING id', [user.id, await hashPassword(password)])
  if (!r) throw new DomainError('CONFLICT', 'You already have a password. Use change password instead.')
}

export async function changePassword(user: User, sessionId: string, current: string, next: string) {
  await verifyPassword(user.id, current)
  validatePassword(next)
  await q.exec('UPDATE users SET password_hash=$2 WHERE id=$1', [user.id, await hashPassword(next)])
  await revokeAllSessions(user.id, sessionId)
}

// ---- profile -----------------------------------------------------------------------------------------------

export async function updateProfile(userId: string, patch: { name?: string; company?: string; roleTitle?: string }) {
  const sets: string[] = []; const params: unknown[] = [userId]
  if (patch.name !== undefined) { const v = patch.name.trim(); if (!v || v.length > 100) throw new DomainError('VALIDATION', 'Enter your name.', { field: 'name' }); params.push(v); sets.push(`name=$${params.length}`) }
  if (patch.company !== undefined) { if (patch.company.length > 100) throw new DomainError('VALIDATION', 'Company is too long.', { field: 'company' }); params.push(patch.company.trim()); sets.push(`company=$${params.length}`) }
  if (patch.roleTitle !== undefined) {
    if (!['founder', 'tech_lead', 'developer', 'other'].includes(patch.roleTitle)) throw new DomainError('VALIDATION', 'Pick a role.', { field: 'role' })
    params.push(patch.roleTitle); sets.push(`role_title=$${params.length}`)
  }
  if (sets.length) await q.exec(`UPDATE users SET ${sets.join(', ')} WHERE id=$1`, params)
}

export async function updatePreferences(userId: string, patch: Partial<Preferences>) {
  const cur = (await getUserById(userId))!.preferences
  const next = { ...cur, ...patch }
  if (!['system', 'light', 'dark'].includes(next.theme)) throw new DomainError('VALIDATION', 'Pick a theme.', { field: 'theme' })
  if (!['next_ts', 'fastapi'].includes(next.stack)) throw new DomainError('VALIDATION', 'Pick a stack.', { field: 'stack' })
  if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(next.language)) throw new DomainError('VALIDATION', 'Pick a language.', { field: 'language' })
  try { new Intl.DateTimeFormat('en', { timeZone: next.timezone }) } catch { throw new DomainError('VALIDATION', 'That time zone is not recognised.', { field: 'timezone' }) }
  await q.exec('UPDATE users SET preferences=$2::jsonb WHERE id=$1', [userId, JSON.stringify(next)])
}

export async function markChecklist(userId: string, key: string) {
  await q.exec(`UPDATE users SET checklist = checklist || jsonb_build_object($2::text, true) WHERE id=$1`, [userId, key])
}

// ---- lifecycle ---------------------------------------------------------------------------------------------

/** Workspaces the user owns alone: they are paused (or removed) along with the account. */
const ownedAlone = `SELECT w.id FROM workspaces w WHERE w.owner_id=$1 AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id=w.id AND m.user_id<>$1 AND m.role IN ('owner','admin'))`

export async function deactivateAccount(user: User, password: string) {
  await verifyPassword(user.id, password)
  await withTx(async (tx) => {
    await tx.query(`UPDATE users SET status='deactivated', deactivated_at=now(), delete_after=now() + interval '30 days' WHERE id=$1`, [user.id])
    await tx.query(`UPDATE builds SET status='cancelled', finished_at=now(), cancel_reason='account' WHERE status IN ('planning','building','assembling','verifying','repairing') AND project_id IN (SELECT p.id FROM projects p WHERE p.workspace_id IN (${ownedAlone}))`, [user.id])
    await tx.query(`UPDATE workspaces SET status='paused' WHERE id IN (${ownedAlone}) AND status='active'`, [user.id])
    await tx.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [user.id])
  })
}

export async function reactivateAccount(userId: string) {
  await withTx(async (tx) => {
    await tx.query(`UPDATE users SET status='active', deactivated_at=NULL, delete_after=NULL WHERE id=$1`, [userId])
    await tx.query(`UPDATE workspaces SET status='active' WHERE id IN (${ownedAlone}) AND status='paused'`, [userId])
  })
}

export async function requestAccountDeletion(user: User, password: string) {
  await verifyPassword(user.id, password)
  await withTx(async (tx) => {
    await tx.query(`UPDATE users SET status='pending_delete', delete_after=now() + interval '7 days' WHERE id=$1`, [user.id])
    await tx.query(`UPDATE builds SET status='cancelled', finished_at=now(), cancel_reason='account' WHERE status IN ('planning','building','assembling','verifying','repairing') AND project_id IN (SELECT p.id FROM projects p WHERE p.workspace_id IN (${ownedAlone}))`, [user.id])
    await tx.query(`UPDATE workspaces SET status='paused' WHERE id IN (${ownedAlone}) AND status='active'`, [user.id])
    await tx.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [user.id])
  })
}

export async function cancelAccountDeletion(user: User) {
  if (user.status !== 'pending_delete') throw new DomainError('INVALID_STATE', 'No deletion is scheduled.')
  await reactivateAccount(user.id)
}

/** Permanently remove accounts whose grace period (7 days after deletion, 30 days after deactivation) has passed, with the workspaces they own alone. */
export async function purgeExpiredAccounts(): Promise<number> {
  const due = await q.rows(`SELECT id FROM users WHERE status IN ('pending_delete','deactivated') AND delete_after IS NOT NULL AND delete_after < now()`)
  for (const u of due) {
    await withTx(async (tx) => {
      await tx.query(`DELETE FROM workspaces WHERE id IN (${ownedAlone})`, [u.id])
      await tx.query('UPDATE workspaces SET owner_id=(SELECT user_id FROM memberships m WHERE m.workspace_id=workspaces.id AND m.user_id<>$1 ORDER BY CASE m.role WHEN \'owner\' THEN 0 WHEN \'admin\' THEN 1 ELSE 2 END LIMIT 1) WHERE owner_id=$1', [u.id])
      await tx.query('DELETE FROM users WHERE id=$1', [u.id])
    })
  }
  return due.length
}
