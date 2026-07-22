import type { Metadata } from 'next'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input, Select } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { listInvitations, listMembers } from '@/modules/workspaces'
import { ROLES, ROLE_BLURB } from '@/modules/rbac'
import { inviteAction, removeAction, revokeInviteAction, roleAction } from './actions'

export const metadata: Metadata = { title: 'Members and roles' }
export const dynamic = 'force-dynamic'

export default async function Members({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { user, tenant } = await requireTenant(ws, 'settings/members')
  const [members, invites] = await Promise.all([listMembers(tenant.workspace.id), listInvitations(tenant.workspace.id)])
  const admin = tenant.can('members')
  return (
    <div className="grid gap-10">
      <section aria-labelledby="m"><h2 id="m" className="text-lg font-semibold">Members</h2>
        <div className="mt-3 overflow-x-auto rounded-2xl border border-line bg-surface"><table className="w-full min-w-[560px] text-left text-sm"><caption className="sr-only">Members</caption>
          <thead className="border-b border-line text-muted"><tr><th className="px-4 py-2.5 font-medium">Person</th><th className="px-4 py-2.5 font-medium">Role</th><th className="px-4 py-2.5" /></tr></thead>
          <tbody>{members.map((m: any) => (
            <tr key={m.id} className="border-b border-line last:border-0 align-top">
              <td className="px-4 py-3">{m.name}{m.id === user.id ? ' (you)' : ''}<span className="block text-[13px] text-muted">{m.email}</span></td>
              <td className="px-4 py-3">{admin && m.role !== 'owner' && m.id !== user.id ? (
                <ActionForm action={roleAction.bind(null, ws, m.id)} submit="Change" variant="secondary" size="sm" className="flex items-center gap-2"><label className="sr-only" htmlFor={`r-${m.id}`}>Role of {m.name}</label><Select id={`r-${m.id}`} name="role" defaultValue={m.role} className="!h-8 w-32 !text-[13px]">{ROLES.filter((r) => r !== 'owner').map((r) => <option key={r}>{r}</option>)}</Select></ActionForm>
              ) : m.role}</td>
              <td className="px-4 py-3 text-right">{(admin && m.role !== 'owner' && m.id !== user.id) || (m.id === user.id && m.role !== 'owner') ? <ActionForm action={removeAction.bind(null, ws, m.id)} submit={m.id === user.id ? 'Leave' : 'Remove'} variant="ghost" size="sm">{null}</ActionForm> : null}</td>
            </tr>))}</tbody></table></div>
      </section>
      {admin && (
        <section aria-labelledby="i"><h2 id="i" className="text-lg font-semibold">Invite someone</h2>
          <ActionForm action={inviteAction.bind(null, ws)} submit="Send invitation" resetOnSuccess className="mt-3 grid max-w-xl gap-4">
            <Field label="Email" htmlFor="email"><Input id="email" name="email" type="email" required /></Field>
            <Field label="Role" htmlFor="role"><Select id="role" name="role" defaultValue="builder">{ROLES.filter((r) => r !== 'owner').map((r) => <option key={r} value={r}>{r}</option>)}</Select></Field>
          </ActionForm>
          {invites.length > 0 && <ul className="mt-5 divide-y divide-line rounded-xl border border-line bg-surface">{invites.map((i: any) => <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"><span>{i.email} <span className="text-muted">as {i.role}, pending</span></span><ActionForm action={revokeInviteAction.bind(null, ws, i.id)} submit="Revoke" variant="ghost" size="sm">{null}</ActionForm></li>)}</ul>}
        </section>
      )}
      <section aria-labelledby="r"><h2 id="r" className="text-lg font-semibold">What each role can do</h2>
        <dl className="mt-3 grid max-w-2xl gap-2 text-sm">{ROLES.map((r) => <div key={r} className="flex gap-4"><dt className="w-24 shrink-0 font-medium">{r}</dt><dd className="text-ink-2">{ROLE_BLURB[r]}</dd></div>)}</dl>
      </section>
    </div>
  )
}
