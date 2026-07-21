import { NextResponse, type NextRequest } from 'next/server'
import { secureCookies } from '@/lib/env'
import { OAUTH_COOKIE, safeNext } from '@/lib/server/session'
import { isProvider, startOAuth } from '@/modules/oauth'

export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params
  if (!isProvider(provider)) return new NextResponse('Not found', { status: 404 })
  try {
    const { url, cookie } = startOAuth(provider, safeNext(req.nextUrl.searchParams.get('next'), '/app'))
    const res = NextResponse.redirect(url)
    res.cookies.set(OAUTH_COOKIE, cookie, { httpOnly: true, secure: secureCookies(), sameSite: 'lax', path: '/api/auth/oauth', maxAge: 600 })
    return res
  } catch { return new NextResponse('Not found', { status: 404 }) }
}
