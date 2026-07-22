import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { ActionForm } from '@/components/ui/action-form'
import { Wordmark } from '@/components/brand'
import { requireAuth } from '@/lib/server/session'
import { cancelDeletionAction } from './actions'

export const metadata: Metadata = { title: 'Account scheduled for deletion' }

export default async function PendingDelete() {
  const { user } = await requireAuth({ allowPendingDelete: true })
  if (user.status !== 'pending_delete') redirect('/app')
  return (
    <div className="grid min-h-dvh place-items-center px-4"><div className="w-full max-w-md"><div className="mb-8 flex justify-center"><Wordmark /></div>
      <main id="main" className="rounded-2xl border border-line bg-surface p-8 shadow-lift">
        <h1 className="text-2xl font-semibold">Your account is scheduled for deletion</h1>
        <p className="mt-3 text-ink-2">On {user.deleteAfter?.toLocaleDateString('en', { dateStyle: 'long' })} your workspace, workflows, runs, history and keys are removed for good. Until then workflows stay paused and API keys are off. You can still change your mind.</p>
        <ActionForm action={cancelDeletionAction} submit="Keep my account" className="mt-5">{null}</ActionForm>
        <form action="/logout" method="post" className="mt-4"><button className="text-sm text-muted underline">Log out</button></form>
      </main></div></div>
  )
}
