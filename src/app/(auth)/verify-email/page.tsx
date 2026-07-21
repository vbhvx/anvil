import type { Metadata } from 'next'
import Link from 'next/link'
import { ActionForm } from '@/components/ui/action-form'
import { LinkButton } from '@/components/ui/button'
import { devMailEnabled } from '@/modules/mail'
import { isDomainError } from '@/lib/errors'
import { getAuth, homeFor } from '@/lib/server/session'
import { verifyEmail } from '@/modules/identity'
import { resendAction } from './actions'

export const metadata: Metadata = { title: 'Verify your email' }

export default async function VerifyEmail({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams
  const auth = await getAuth()
  if (token) {
    let error: string | null = null
    try { await verifyEmail(token) } catch (e) { error = isDomainError(e) ? e.message : 'Something went wrong. Try the link again.' }
    return (
      <>
        <h1 className="text-2xl font-semibold">{error ? 'Link not valid' : 'Email verified'}</h1>
        <p className="mt-3 text-ink-2">{error ?? 'You can now publish workflows and create API keys.'}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          {auth && !auth.session.mfaPending ? <LinkButton href={await homeFor(auth.user)}>Continue</LinkButton> : <LinkButton href="/login">Log in</LinkButton>}
          {error && auth && <LinkButton href="/verify-email" variant="secondary">Send a new link</LinkButton>}
        </div>
      </>
    )
  }
  return (
    <>
      <h1 className="text-2xl font-semibold">Check your email</h1>
      <p className="mt-3 text-ink-2">{auth ? <>We sent a link to <strong>{auth.user.email}</strong>. It works for 24 hours.</> : 'We sent you a link. It works for 24 hours.'}</p>
      {devMailEnabled() && <p className="mt-3 text-sm text-muted">Email in this build goes to the <Link href={`/dev/mail${auth ? `?to=${encodeURIComponent(auth.user.email)}` : ''}`} className="underline">development outbox</Link>.</p>}
      {auth ? (
        <>
          {auth.user.emailVerified && <p className="mt-3 rounded-lg bg-ok-soft px-3 py-2 text-sm text-ok">Your email is already verified.</p>}
          <ActionForm action={resendAction} submit="Resend the link" variant="secondary" className="mt-5">{null}</ActionForm>
          <div className="mt-4"><LinkButton href={await homeFor(auth.user)} variant="ghost">Continue to Anvil</LinkButton></div>
        </>
      ) : <div className="mt-6"><LinkButton href="/login">Log in</LinkButton></div>}
    </>
  )
}
