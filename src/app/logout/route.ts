import { NextResponse, type NextRequest } from 'next/server'
import { SESSION_COOKIE } from '@/lib/server/session'
import { revokeSessionByToken } from '@/modules/identity'

/** POST only: ends the session, clears the cookie and returns to the login page. */
export async function POST(req: NextRequest) {
  const origin = req.headers.get('origin')
  if (origin && new URL(origin).host !== req.headers.get('host')) return new NextResponse('Bad origin', { status: 403 })
  const token = req.cookies.get(SESSION_COOKIE())?.value
  if (token) await revokeSessionByToken(token).catch(() => {})
  // A relative Location keeps the redirect on the origin the person used (the CSP form-action 'self' blocks a cross-host redirect).
  const res = new NextResponse(null, { status: 303, headers: { location: '/login' } })
  res.cookies.delete(SESSION_COOKIE())
  return res
}
