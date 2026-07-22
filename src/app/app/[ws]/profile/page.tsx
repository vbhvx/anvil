import type { Metadata } from 'next'
import Link from 'next/link'
import { PageHeader } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input, Select } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { configuredProviders, listLinkedAccounts } from '@/modules/oauth'
import { q } from '@/lib/db'
import { timeAgo } from '@/lib/utils'
import { profileAction } from './actions'

export const metadata: Metadata = { title: 'Profile' }
export const dynamic = 'force-dynamic'

export default async function Profile({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { user } = await requireTenant(ws, 'profile')
  const [linked, activity] = await Promise.all([listLinkedAccounts(user.id), q.rows(`SELECT action, target, created_at FROM audit_log WHERE actor_id=$1 ORDER BY created_at DESC LIMIT 15`, [user.id])])
  return (
    <>
      <PageHeader title="Profile" sub={user.email} />
      <div className="grid gap-10 lg:grid-cols-2">
        <section aria-labelledby="info"><h2 id="info" className="text-lg font-semibold">Personal information</h2>
          <ActionForm action={profileAction.bind(null, ws)} submit="Save" className="mt-3 grid gap-4">
            <Field label="Name" htmlFor="name"><Input id="name" name="name" defaultValue={user.name} required /></Field>
            <Field label="Company" htmlFor="company"><Input id="company" name="company" defaultValue={user.company} /></Field>
            <Field label="Role" htmlFor="role"><Select id="role" name="role" defaultValue={user.roleTitle}><option value="founder">Founder</option><option value="tech_lead">Tech lead</option><option value="developer">Developer</option><option value="other">Other</option></Select></Field>
          </ActionForm>
          <p className="mt-3 text-sm text-ink-2">Email {user.emailVerified ? 'verified' : 'not verified yet'}. Member since {user.createdAt.toLocaleDateString()}.</p>
        </section>
        <div className="grid content-start gap-10">
          <section aria-labelledby="conn"><h2 id="conn" className="text-lg font-semibold">Connected accounts</h2>
            {linked.length === 0 ? <p className="mt-2 text-ink-2">None. {configuredProviders().length ? 'Sign in with Google or GitHub on the login page to link one.' : 'Google and GitHub sign-in are not configured in this build.'}</p> : <ul className="mt-2 grid gap-1 text-sm">{linked.map((l: any) => <li key={l.id}><span className="font-medium capitalize">{l.provider}</span> <span className="text-ink-2">{l.email}</span></li>)}</ul>}
          </section>
          <section aria-labelledby="act"><h2 id="act" className="text-lg font-semibold">Your recent activity</h2>
            {activity.length === 0 ? <p className="mt-2 text-ink-2">Nothing yet.</p> : <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-surface text-sm">{activity.map((a: any, i: number) => <li key={i} className="flex justify-between gap-3 px-4 py-2"><span><span className="font-mono text-[13px]">{a.action}</span> {a.target}</span><span className="text-muted">{timeAgo(a.created_at)}</span></li>)}</ul>}
            <p className="mt-2 text-sm"><Link href={`/app/${ws}/activity`} className="text-accent underline">Workspace activity log</Link></p>
          </section>
        </div>
      </div>
    </>
  )
}
