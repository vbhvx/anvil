import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ActionForm } from '@/components/ui/action-form'
import { Check, Field, Input, Select } from '@/components/ui/field'
import { Wordmark } from '@/components/brand'
import { Check as Tick, Ring } from '@/components/ui/icons'
import { requireAuth, onboardingPath } from '@/lib/server/session'
import { getChecklist, isStep, STEPS, stepIndex } from '@/modules/onboarding'
import { listWorkspacesForUser } from '@/modules/workspaces'
import type { User } from '@/modules/identity'
import { finishAction, preferencesAction, profileAction, workspaceAction } from './actions'

export const metadata: Metadata = { title: 'Set up Anvil' }
const TITLES = { profile: 'Profile', preferences: 'Preferences', workspace: 'Workspace setup', checklist: 'Launch checklist' } as const

export default async function Onboarding({ params }: { params: Promise<{ step: string }> }) {
  const { step } = await params
  if (!isStep(step)) notFound()
  const { user } = await requireAuth({ allowUnfinishedOnboarding: true, next: `/onboarding/${step}` })
  if (user.onboardingDone) redirect('/app')
  if (stepIndex(step) > stepIndex(user.onboardingStep)) redirect(onboardingPath(user))
  const idx = stepIndex(step)
  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      <div className="flex items-center justify-between"><Wordmark /><form action="/logout" method="post"><button className="text-sm text-muted underline">Log out</button></form></div>
      <ol className="mt-8 flex gap-2" aria-label="Progress">
        {STEPS.map((s, i) => <li key={s} aria-current={i === idx ? 'step' : undefined} className={`flex-1 border-t-2 pt-2 text-[13px] ${i <= idx ? 'border-accent text-ink' : 'border-line text-muted'}`}>{i < idx ? <Link href={`/onboarding/${s}`} className="underline">{TITLES[s]}</Link> : TITLES[s]}</li>)}
      </ol>
      <main id="main" className="mt-8 rounded-2xl border border-line bg-surface p-6 sm:p-8">
        <h1 className="text-2xl font-semibold">{TITLES[step]}</h1>
        {step === 'profile' && (
          <ActionForm action={profileAction} submit="Continue" className="mt-5 grid gap-4">
            <Field label="Name" htmlFor="name"><Input id="name" name="name" defaultValue={user.name} required /></Field>
            <Field label="Organization" htmlFor="company"><Input id="company" name="company" defaultValue={user.company} /></Field>
            <Field label="Role" htmlFor="role" hint="This only tunes what we show first.">
              <Select id="role" name="role" defaultValue={user.roleTitle}><option value="founder">Founder</option><option value="tech_lead">Tech lead</option><option value="developer">Developer</option><option value="other">Other</option></Select>
            </Field>
          </ActionForm>
        )}
        {step === 'preferences' && (
          <ActionForm action={preferencesAction} submit="Continue" className="mt-5 grid gap-4">
            <Field label="Preferred stack" htmlFor="stack" hint="New projects start with this. You can change it per project."><Select id="stack" name="stack" defaultValue={user.preferences.stack}><option value="next_ts">Next.js + TypeScript</option><option value="fastapi">FastAPI + Python</option></Select></Field>
            <Field label="Theme" htmlFor="theme"><Select id="theme" name="theme" defaultValue={user.preferences.theme}><option value="system">Match my system</option><option value="light">Light</option><option value="dark">Dark</option></Select></Field>
            <fieldset className="grid gap-3"><legend className="text-sm font-medium">Email me when</legend>
              <Check name="notify_review" label="A review is waiting for me" hint="A change set or an export needs a reviewer." defaultChecked={user.preferences.notify_review} />
              <Check name="notify_build" label="A build finished" hint="Also when a plan is ready for approval." defaultChecked={user.preferences.notify_build} />
              <Check name="notify_verify" label="Verification failed" hint="A repair task was created." defaultChecked={user.preferences.notify_verify} />
            </fieldset>
          </ActionForm>
        )}
        {step === 'workspace' && (
          <ActionForm action={workspaceAction} submit="Create workspace" className="mt-5 grid gap-4">
            <Field label="Workspace name" htmlFor="name"><Input id="name" name="name" defaultValue={user.company || ''} placeholder="Acme Builds" required /></Field>
            <Field label="Default plan approval" htmlFor="plan_approval" hint="Whether a person approves the task graph before any code is generated."><Select id="plan_approval" name="plan_approval" defaultValue="require"><option value="require">Require plan approval</option><option value="auto">Auto-start builds</option></Select></Field>
            <Check name="export_requires_review" label="Exports need a reviewer" hint="A zip or GitHub export waits for a reviewer, admin or owner to approve it." defaultChecked />
          </ActionForm>
        )}
        {step === 'checklist' && <Checklist user={user} />}
      </main>
    </div>
  )
}

async function Checklist({ user }: { user: User }) {
  const all = await listWorkspacesForUser(user.id)
  const ws = all.find((w) => w.id === user.lastWorkspaceId) ?? all[0]
  if (!ws) redirect('/onboarding/workspace')
  const items = await getChecklist(user, ws.id, ws.slug)
  return (
    <>
      <p className="mt-2 text-ink-2">Nine steps take you from an empty workspace to an exported repository. Each opens the right page; you can finish them later from the dashboard.</p>
      <ol className="mt-5 grid gap-3">
        {items.map((it) => (
          <li key={it.key} className="flex items-start gap-3 rounded-xl border border-line p-3">
            <span className={it.done ? 'text-ok' : 'text-muted'}>{it.done ? <Tick width={18} height={18} /> : <Ring width={18} height={18} />}</span>
            <div className="min-w-0"><p className="font-medium">{it.href ? <Link href={it.href} className="underline decoration-line-strong hover:decoration-accent">{it.title}</Link> : it.title}<span className="sr-only">{it.done ? ' (done)' : ' (not done)'}</span></p><p className="text-[13px] text-muted">{it.hint}</p></div>
          </li>
        ))}
      </ol>
      <ActionForm action={finishAction} submit="Finish onboarding" className="mt-6">{null}</ActionForm>
    </>
  )
}
