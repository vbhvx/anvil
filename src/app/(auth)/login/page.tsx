import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { homeFor, optionalAuth, safeNext } from '@/lib/server/session'
import { OAuthButtons } from '../oauth-buttons'
import { LoginForm } from './form'

export const metadata: Metadata = { title: 'Log in' }

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; reset?: string; error?: string }> }) {
  const auth = await optionalAuth()
  if (auth) redirect(await homeFor(auth.user))
  const sp = await searchParams
  const next = safeNext(sp.next, '') || undefined
  return (
    <>
      <h1 className="text-2xl font-semibold">Log in</h1>
      {sp.reset && <p role="status" className="mt-3 rounded-lg bg-ok-soft px-3 py-2 text-sm text-ok">Password changed. You were signed out everywhere; log in with the new one.</p>}
      {sp.error && <p role="alert" className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{sp.error}</p>}
      <LoginForm next={next} />
      <p className="mt-4 text-sm"><Link href="/forgot-password" className="text-accent underline">Forgot password?</Link></p>
      <OAuthButtons next={next} />
      <p className="mt-6 text-center text-sm text-ink-2">New to Anvil? <Link href="/signup" className="font-medium text-accent underline">Sign up</Link></p>
    </>
  )
}
