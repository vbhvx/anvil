import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getAuth, homeFor, safeNext } from '@/lib/server/session'
import { OtpForm } from './form'

export const metadata: Metadata = { title: 'Two-factor code' }

export default async function Otp({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const auth = await getAuth()
  if (!auth) redirect('/login')
  if (!auth.session.mfaPending) redirect(await homeFor(auth.user))
  const next = safeNext((await searchParams).next, '') || undefined
  return (<><h1 className="text-2xl font-semibold">Enter your code</h1><p className="mt-2 text-ink-2">Your password was right. This account has two-factor authentication on.</p><OtpForm next={next} /></>)
}
