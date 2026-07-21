import 'server-only'
import { cache } from 'react'
import { cookies, headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { randomUUID } from 'node:crypto'
import { secureCookies } from '@/lib/env'
import { getSessionUser, revokeSessionByToken, type SessionInfo, type User } from '@/modules/identity'
import { listWorkspacesForUser, resolveTenant, type Tenant } from '@/modules/workspaces'
import { isStep, STEPS } from '@/modules/onboarding'

export const SESSION_COOKIE = () => (secureCookies() ? '__Host-anvil_session' : 'anvil_session')
export const THEME_COOKIE = 'anvil_theme'
export const OAUTH_COOKIE = 'anvil_oauth'

export async function setSessionCookie(token: string) {
  const jar = await cookies()
  jar.set(SESSION_COOKIE(), token, { httpOnly: true, secure: secureCookies(), sameSite: 'lax', path: '/', maxAge: 30 * 86_400 })
}
export async function clearSessionCookie() {
  const jar = await cookies()
  const token = jar.get(SESSION_COOKIE())?.value
  if (token) await revokeSessionByToken(token).catch(() => {})
  jar.delete(SESSION_COOKIE())
}

/** Copy the saved theme into the cookie the root layout reads, so it follows the person to a new browser. */
export async function applyTheme(user: Pick<User, 'preferences'>) {
  const jar = await cookies()
  const t = user.preferences.theme
  if (t === 'light' || t === 'dark') jar.set(THEME_COOKIE, t, { path: '/', maxAge: 365 * 86_400, sameSite: 'lax' })
  else jar.delete(THEME_COOKIE)
}

export const getRequestMeta = cache(async () => {
  const h = await headers()
  const fwd = h.get('x-forwarded-for')?.split(',')[0]?.trim()
  return { ip: fwd || h.get('x-real-ip') || undefined, userAgent: h.get('user-agent') ?? undefined, requestId: h.get('x-request-id') ?? randomUUID() }
})

export const getAuth = cache(async (): Promise<{ user: User; session: SessionInfo } | null> => {
  const jar = await cookies()
  return getSessionUser(jar.get(SESSION_COOKIE())?.value)
})

/** Same-origin path for `?next=`: rejects absolute, protocol-relative and backslash tricks. */
export function safeNext(next: string | null | undefined, fallback = '/app'): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\') || /[\r\n\\]/.test(next)) return fallback
  return next
}

export const onboardingPath = (user: User) => `/onboarding/${isStep(user.onboardingStep) ? user.onboardingStep : STEPS[0]}`

/** Where a signed-in person lands: unfinished onboarding, else the last workspace's dashboard, else the first. */
export async function homeFor(user: User): Promise<string> {
  if (user.status === 'pending_delete') return '/account/delete'
  if (!user.onboardingDone) return onboardingPath(user)
  const ws = await listWorkspacesForUser(user.id)
  const last = ws.find((w) => w.id === user.lastWorkspaceId) ?? ws[0]
  return last ? `/app/${last.slug}/dashboard` : '/onboarding/workspace'
}

/**
 * Gate for signed-in pages. Logged-out visitors go to /login with a validated `next`; a half-open session (password
 * done, second factor pending) goes to /otp; unfinished onboarding redirects every page to onboarding.
 */
export async function requireAuth(opts: { next?: string; allowUnfinishedOnboarding?: boolean; allowPendingDelete?: boolean; allowUnverified?: boolean } = {}) {
  const auth = await getAuth()
  const hdr = (await headers()).get('x-next-path')
  const next = safeNext(hdr ?? opts.next ?? '/app')
  if (!auth) redirect(`/login?next=${encodeURIComponent(next)}`)
  if (auth.session.mfaPending) redirect(`/otp?next=${encodeURIComponent(next)}`)
  if (auth.user.status === 'pending_delete' && !opts.allowPendingDelete) redirect('/account/delete')
  if (!auth.user.emailVerified && !opts.allowUnverified && auth.user.status !== 'pending_delete') redirect('/verify-email')
  if (!auth.user.onboardingDone && !opts.allowUnfinishedOnboarding && auth.user.status !== 'pending_delete') redirect(onboardingPath(auth.user))
  return auth
}

export async function optionalAuth() {
  const auth = await getAuth()
  return auth && !auth.session.mfaPending ? auth : null
}

const tenantOnce = cache(async (userId: string, slug: string) => resolveTenant(userId, slug))

/** Gate for /app/[ws]/**: not a member and missing are the same 404. */
export async function requireTenant(slug: string, path = 'dashboard') {
  const { user, session } = await requireAuth({ next: `/app/${slug}/${path}` })
  const tenant = await tenantOnce(user.id, slug)
  if (!tenant) notFound()
  return { user, session, tenant: tenant as Tenant }
}

export async function actionAuth() {
  const auth = await getAuth()
  if (!auth || auth.session.mfaPending) redirect('/login')
  return auth
}
export async function actionTenant(slug: string) {
  const { user, session } = await actionAuth()
  const tenant = await tenantOnce(user.id, slug)
  if (!tenant) notFound()
  return { user, session, tenant }
}

/** For the second-factor step: the session exists but is still half-open. */
export async function actionAuthPending() {
  const auth = await getAuth()
  if (!auth) redirect('/login')
  return auth
}
