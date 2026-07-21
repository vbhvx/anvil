import { NextResponse, type NextRequest } from 'next/server'
import { secureCookies } from '@/lib/env'
import { OAUTH_COOKIE, SESSION_COOKIE, safeNext } from '@/lib/server/session'
import { createSession, getUserById } from '@/modules/identity'
import { exchangeCode, findOrCreateOAuthUser, isProvider, openState } from '@/modules/oauth'
import { isDomainError } from '@/lib/errors'

export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params
  const fail = (msg: string) => NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(msg)}`, req.url))
  if (!isProvider(provider)) return new NextResponse('Not found', { status: 404 })
  const sealed = openState(req.cookies.get(OAUTH_COOKIE)?.value)
  const code = req.nextUrl.searchParams.get('code')
  if (!sealed || !code || sealed.state !== req.nextUrl.searchParams.get('state')) return fail('The sign-in could not be verified. Try again.')
  try {
    const profile = await exchangeCode(provider, code, sealed.verifier)
    const { userId } = await findOrCreateOAuthUser(provider, profile)
    const user = (await getUserById(userId))!
    if (user.status === 'deactivated') return fail('This account is deactivated. Log in with your password to reactivate it.')
    const s = await createSession(userId, { userAgent: req.headers.get('user-agent') ?? undefined }, { mfaPending: user.totpEnabled })
    const dest = user.totpEnabled ? `/otp?next=${encodeURIComponent(sealed.next)}` : user.onboardingDone ? safeNext(sealed.next) : '/app'
    const res = NextResponse.redirect(new URL(dest, req.url))
    res.cookies.set(SESSION_COOKIE(), s.token, { httpOnly: true, secure: secureCookies(), sameSite: 'lax', path: '/', maxAge: 30 * 86_400 })
    res.cookies.delete(OAUTH_COOKIE)
    return res
  } catch (e) { return fail(isDomainError(e) ? e.message : 'Sign-in failed. Try again.') }
}
