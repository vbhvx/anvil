import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { ActionForm } from '@/components/ui/action-form'
import { LinkButton } from '@/components/ui/button'
import { Wordmark } from '@/components/brand'
import { optionalAuth } from '@/lib/server/session'
import { getInvitation } from '@/modules/workspaces'
import { acceptInviteAction } from './actions'

export const metadata: Metadata = { title: 'Join a workspace' }

export default async function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const inv = await getInvitation(token)
  const auth = await optionalAuth()
  if (!inv) return <Shell><h1 className="text-2xl font-semibold">Invitation not valid</h1><p className="mt-3 text-ink-2">It may have expired or already been used. Ask for a new one.</p></Shell>
  if (!auth) redirect(`/login?next=${encodeURIComponent(`/invite/${token}`)}`)
  return (
    <Shell>
      <h1 className="text-2xl font-semibold">Join {inv.workspace_name}</h1>
      <p className="mt-3 text-ink-2">You are invited as <strong>{inv.role}</strong> ({inv.email}). You are signed in as {auth.user.email}.</p>
      <ActionForm action={acceptInviteAction} submit="Accept invitation" className="mt-5"><input type="hidden" name="token" value={token} /></ActionForm>
      <div className="mt-4"><LinkButton href="/app" variant="ghost">Not now</LinkButton></div>
    </Shell>
  )
}
function Shell({ children }: { children: React.ReactNode }) {
  return <div className="grid min-h-dvh place-items-center px-4"><div className="w-full max-w-md"><div className="mb-8 flex justify-center"><Wordmark /></div><main id="main" className="rounded-2xl border border-line bg-surface p-8 shadow-lift">{children}</main></div></div>
}
