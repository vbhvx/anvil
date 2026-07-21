import { NextResponse, type NextRequest } from 'next/server'

/**
 * Cheap gate in front of the console: no session cookie means log in first, and the page that was asked for is kept in
 * `next`. Real authorisation (session validity, membership, role) happens on the server in each page and action.
 * The requested path is also passed down so server-side redirects keep the exact deep link.
 */
export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl
  const hasSession = req.cookies.has('anvil_session') || req.cookies.has('__Host-anvil_session')
  if (!hasSession && (pathname === '/app' || pathname.startsWith('/app/') || pathname.startsWith('/onboarding'))) {
    const url = req.nextUrl.clone()
    url.pathname = '/login'
    url.search = `?next=${encodeURIComponent(pathname + search)}`
    return NextResponse.redirect(url)
  }
  const headers = new Headers(req.headers)
  headers.set('x-next-path', pathname + search)
  return NextResponse.next({ request: { headers } })
}

export const config = { matcher: ['/app', '/app/:path*', '/onboarding/:path*'] }
