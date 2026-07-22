import type { Metadata } from 'next'
import { ActionForm } from '@/components/ui/action-form'
import { ConfirmDialog } from '@/components/ui/misc'
import { Check, Field, Input, Select } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { accountAction, deleteWorkspaceAction, policiesAction, renameAction } from './actions'

export const metadata: Metadata = { title: 'Account settings' }
export const dynamic = 'force-dynamic'
const ZONES = ['UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Sao_Paulo', 'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Africa/Lagos', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney']

export default async function AccountSettings({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { user, tenant } = await requireTenant(ws, 'settings/account')
  const p = user.preferences
  const zones = ZONES.includes(p.timezone) ? ZONES : [p.timezone, ...ZONES]
  return (
    <div className="grid max-w-2xl gap-10">
      <section aria-labelledby="me"><h2 id="me" className="text-lg font-semibold">You</h2>
        <ActionForm action={accountAction.bind(null, ws)} submit="Save" className="mt-3 grid gap-4">
          <Field label="Name" htmlFor="name"><Input id="name" name="name" defaultValue={user.name} required /></Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Language" htmlFor="language"><Select id="language" name="language" defaultValue={p.language}><option value="en">English</option><option value="de">Deutsch</option><option value="es">Espanol</option><option value="fr">Francais</option></Select></Field>
            <Field label="Time zone" htmlFor="timezone"><Select id="timezone" name="timezone" defaultValue={p.timezone}>{zones.map((z) => <option key={z}>{z}</option>)}</Select></Field>
            <Field label="Theme" htmlFor="theme"><Select id="theme" name="theme" defaultValue={p.theme}><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></Select></Field>
          </div>
          <Field label="Preferred stack" htmlFor="stack"><Select id="stack" name="stack" defaultValue={p.stack}><option value="next_ts">Next.js + TypeScript</option><option value="fastapi">FastAPI + Python</option></Select></Field>
          <fieldset className="grid gap-3"><legend className="text-sm font-medium">Notifications</legend>
            <Check name="notify_review" label="A review is waiting for me" defaultChecked={p.notify_review} /><Check name="notify_build" label="A build finished or needs my plan approval" defaultChecked={p.notify_build} /><Check name="notify_verify" label="Verification failed" defaultChecked={p.notify_verify} />
          </fieldset>
          <p className="text-[13px] text-muted">Language is saved for later; this build ships in English only.</p>
        </ActionForm>
      </section>
      <section aria-labelledby="ws"><h2 id="ws" className="text-lg font-semibold">Workspace</h2>
        <ActionForm action={renameAction.bind(null, ws)} submit="Rename" variant="secondary" className="mt-3 grid gap-4"><Field label="Workspace name" htmlFor="wsname"><Input id="wsname" name="name" defaultValue={tenant.workspace.name} disabled={!tenant.can('members')} /></Field></ActionForm>
        <p className="mt-2 text-sm text-ink-2">Your role: <strong>{tenant.role}</strong>. Plan: {tenant.workspace.plan}.</p>
        {tenant.can('policies') && (
          <ActionForm action={policiesAction.bind(null, ws)} submit="Save policies" variant="secondary" className="mt-6 grid gap-3">
            <Check name="require_plan_approval" label="Require plan approval" hint="Builds wait for a person to approve the task graph before any code is generated." defaultChecked={tenant.workspace.requirePlanApproval} />
            <Check name="export_requires_review" label="Exports need a reviewer" hint="A zip or GitHub export waits in the review queue until a reviewer, admin or owner approves it." defaultChecked={tenant.workspace.exportRequiresReview} />
          </ActionForm>
        )}
      </section>
      {tenant.can('delete_workspace') && (
        <section aria-labelledby="del" className="rounded-2xl border border-bad/40 p-5"><h2 id="del" className="text-lg font-semibold text-bad">Delete this workspace</h2>
          <p className="mt-2 text-sm text-ink-2">Removes every project, repository, build, preview, export and API key in it. This cannot be undone.</p>
          <div className="mt-3"><ConfirmDialog trigger="Delete workspace" title={`Delete ${tenant.workspace.name}?`}>
            <ActionForm action={deleteWorkspaceAction.bind(null, ws)} submit="Delete forever" variant="danger" className="grid gap-3">
              <Field label={`Type ${tenant.workspace.name} to confirm`} htmlFor="confirm"><Input id="confirm" name="confirm" required /></Field>
              <Field label="Your password" htmlFor="dpw"><Input id="dpw" name="password" type="password" autoComplete="current-password" required /></Field>
            </ActionForm></ConfirmDialog></div>
        </section>
      )}
    </div>
  )
}
