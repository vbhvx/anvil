import type { Metadata } from 'next'
import QRCode from 'qrcode'
import { ActionForm } from '@/components/ui/action-form'
import { CopyButton, ConfirmDialog } from '@/components/ui/misc'
import { Field, Input, Select } from '@/components/ui/field'
import { requireTenant } from '@/lib/server/session'
import { listSessions } from '@/modules/identity'
import { pendingTotp, recoveryCodesLeft } from '@/modules/mfa'
import { listApiKeys, SCOPES } from '@/modules/keys'
import { githubConnection } from '@/modules/exports'
import { listProjects } from '@/modules/projects'
import { Check } from '@/components/ui/field'
import { listLinkedAccounts } from '@/modules/oauth'
import { timeAgo } from '@/lib/utils'
import { beginTotpAction, connectGithubAction, createKeyAction, disconnectGithubAction, deactivateAction, deleteAccountAction, disableTotpAction, enableTotpAction, passwordAction, recoveryAction, revokeKeyAction, revokeOthersAction, revokeSessionAction, setPasswordAction } from './actions'

export const metadata: Metadata = { title: 'Security' }
export const dynamic = 'force-dynamic'

const Secret = ({ text }: { text: string }) => <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg p-3"><code className="break-all font-mono text-[13px]">{text}</code><CopyButton text={text} /></div>

export default async function Security({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { user, session, tenant } = await requireTenant(ws, 'settings/security')
  const [sessions, keys, pending, left, linked, github, projects] = await Promise.all([listSessions(user.id), listApiKeys(tenant.workspace.id), pendingTotp(user.id, user.email), recoveryCodesLeft(user.id), listLinkedAccounts(user.id), githubConnection(tenant.workspace.id), listProjects(tenant.workspace.id)])
  const qr = pending ? await QRCode.toDataURL(pending.uri, { margin: 1, width: 180 }) : null
  const canKeys = tenant.can('keys')
  return (
    <div className="grid gap-12">
      <section aria-labelledby="2fa"><h2 id="2fa" className="text-lg font-semibold">Two-factor authentication</h2>
        {user.totpEnabled ? (
          <div className="mt-2 grid max-w-xl gap-4">
            <p className="text-ink-2">On. At sign-in you can use an authenticator code, an emailed code or a recovery code. {left} recovery code{left === 1 ? '' : 's'} left.</p>
            <ActionForm action={recoveryAction.bind(null, ws)} submit="Generate new recovery codes" variant="secondary" size="sm" className="grid gap-2" show="codes">
              <Field label="Password" htmlFor="rp"><Input id="rp" name="password" type="password" autoComplete="current-password" /></Field></ActionForm>
            <ActionForm action={disableTotpAction.bind(null, ws)} submit="Turn off two-factor" variant="ghost" size="sm" className="grid gap-2"><Field label="Password" htmlFor="dp"><Input id="dp" name="password" type="password" autoComplete="current-password" /></Field></ActionForm>
          </div>
        ) : pending ? (
          <div className="mt-3 grid max-w-xl gap-3">
            <p className="text-ink-2">Scan this with an authenticator app, or type the secret in, then enter the 6-digit code it shows.</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr!} alt="QR code for the authenticator secret" width={180} height={180} className="rounded-lg border border-line bg-white" />
            <Secret text={pending.secret} />
            <ActionForm action={enableTotpAction.bind(null, ws)} submit="Turn on" className="grid gap-3" show="codes">
              <Field label="Code" htmlFor="code"><Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" /></Field></ActionForm>
          </div>
        ) : (
          <div className="mt-2"><p className="max-w-xl text-ink-2">Add a second step at sign-in. You will get recovery codes to keep.</p><ActionForm action={beginTotpAction.bind(null, ws)} submit="Set up" variant="secondary" className="mt-3">{null}</ActionForm></div>
        )}
      </section>

      <section aria-labelledby="pw"><h2 id="pw" className="text-lg font-semibold">Password</h2>
        {user.hasPassword ? (
          <ActionForm action={passwordAction.bind(null, ws)} submit="Change password" variant="secondary" resetOnSuccess className="mt-3 grid max-w-md gap-3">
            <Field label="Current password" htmlFor="cur"><Input id="cur" name="current" type="password" autoComplete="current-password" /></Field>
            <Field label="New password" htmlFor="new" hint="12 characters or more, not a known breached password. Your other sessions are signed out."><Input id="new" name="next" type="password" autoComplete="new-password" /></Field>
          </ActionForm>
        ) : (
          <ActionForm action={setPasswordAction.bind(null, ws)} submit="Set password" variant="secondary" className="mt-3 grid max-w-md gap-3"><p className="text-sm text-ink-2">You signed in with Google or GitHub. Set a password to confirm destructive actions.</p><Field label="New password" htmlFor="sp"><Input id="sp" name="next" type="password" autoComplete="new-password" /></Field></ActionForm>
        )}
        {linked.length > 0 && <p className="mt-3 text-sm text-ink-2">Connected: {linked.map((l: any) => l.provider).join(', ')}.</p>}
      </section>

      <section aria-labelledby="sess"><h2 id="sess" className="text-lg font-semibold">Sessions</h2>
        <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-surface">
          {sessions.map((s: any) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
              <span><span className="font-medium">{(s.user_agent ?? 'Unknown browser').slice(0, 60)}</span>{s.id === session.id && <span className="ml-2 rounded bg-accent-soft px-1.5 text-[12px] text-accent">this session</span>}<span className="block text-[13px] text-muted">{s.ip ?? 'unknown address'} · active {timeAgo(s.last_seen_at)}</span></span>
              {s.id !== session.id && <ActionForm action={revokeSessionAction.bind(null, ws, s.id)} submit="Revoke" variant="ghost" size="sm">{null}</ActionForm>}
            </li>
          ))}
        </ul>
        {sessions.length > 1 && <ActionForm action={revokeOthersAction.bind(null, ws)} submit="Sign out everywhere else" variant="secondary" size="sm" className="mt-3">{null}</ActionForm>}
      </section>

      <section aria-labelledby="keys"><h2 id="keys" className="text-lg font-semibold">API keys</h2>
        <p className="mt-1 max-w-2xl text-ink-2">A key belongs to one project and carries scopes: read, write, run builds, create exports. Send it as <code className="font-mono text-[13px]">Authorization: Bearer anv_...</code>. It stops working when revoked, when the project is deleted, or when the workspace owner deactivates. Creating one asks for your password.</p>
        {canKeys ? (
          <ActionForm action={createKeyAction.bind(null, ws)} submit="Create key" variant="secondary" className="mt-4 grid max-w-xl gap-3" show="secret">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name" htmlFor="kn"><Input id="kn" name="name" placeholder="ci pipeline" /></Field>
              <Field label="Project" htmlFor="kp"><Select id="kp" name="project">{projects.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            </div>
            <fieldset className="grid gap-2"><legend className="text-sm font-medium">Scopes</legend>
              {SCOPES.map((sc) => <Check key={sc} name="scope" value={sc} label={sc} defaultChecked={sc === 'projects:read'} />)}
            </fieldset>
            <Field label="Your password" htmlFor="kpw" hint="Required to create a key."><Input id="kpw" name="password" type="password" autoComplete="current-password" /></Field>
            {!user.emailVerified && <p className="text-sm text-warn">Verify your email first: keys cannot be created until you do.</p>}
            {projects.length === 0 && <p className="text-sm text-warn">Create a project first: keys are project-scoped.</p>}
          </ActionForm>
        ) : <p className="mt-3 text-sm text-ink-2">Only admins and owners can create keys.</p>}
        {keys.length > 0 && (
          <div className="mt-4 overflow-x-auto rounded-2xl border border-line bg-surface"><table className="w-full min-w-[560px] text-left text-sm"><caption className="sr-only">API keys</caption>
            <thead className="border-b border-line text-muted"><tr><th className="px-4 py-2.5 font-medium">Name</th><th className="px-4 py-2.5 font-medium">Key</th><th className="px-4 py-2.5 font-medium">Project and scopes</th><th className="px-4 py-2.5 font-medium">Last used</th><th className="px-4 py-2.5" /></tr></thead>
            <tbody>{keys.map((k: any) => <tr key={k.id} className="border-b border-line last:border-0"><td className="px-4 py-2.5">{k.name}</td><td className="px-4 py-2.5 font-mono text-[12.5px]">{k.prefix}...</td><td className="px-4 py-2.5 text-ink-2">{k.project_name}: {(k.scopes as string[]).join(', ')}</td><td className="px-4 py-2.5 text-ink-2">{k.revoked_at ? 'revoked' : k.last_used_at ? timeAgo(k.last_used_at) : 'never'}</td><td className="px-4 py-2.5 text-right">{!k.revoked_at && canKeys && <ActionForm action={revokeKeyAction.bind(null, ws, k.id)} submit="Revoke" variant="ghost" size="sm">{null}</ActionForm>}</td></tr>)}</tbody></table></div>
        )}
      </section>

      <section aria-labelledby="gh"><h2 id="gh" className="text-lg font-semibold">GitHub export</h2>
        <p className="mt-1 max-w-2xl text-ink-2">Exporting to GitHub is a separate step from signing in: nothing is granted at login. In this build the GitHub side is simulated, so connecting records an account name and exports record the commits a real push would create.</p>
        {github ? (
          <div className="mt-3 flex flex-wrap items-center gap-3"><p className="text-sm">Connected as <strong>{github.account_login}</strong> (simulated).</p>{canKeys && <ActionForm action={disconnectGithubAction.bind(null, ws)} submit="Disconnect" variant="ghost" size="sm">{null}</ActionForm>}</div>
        ) : canKeys ? (
          <ActionForm action={connectGithubAction.bind(null, ws)} submit="Connect GitHub export" variant="secondary" className="mt-3 grid max-w-md gap-3">
            <Field label="GitHub user or organisation" htmlFor="gl"><Input id="gl" name="login" placeholder="acme-inc" /></Field>
            <Field label="Your password" htmlFor="gpw"><Input id="gpw" name="password" type="password" autoComplete="current-password" /></Field>
          </ActionForm>
        ) : <p className="mt-3 text-sm text-ink-2">Only admins and owners can connect GitHub export.</p>}
      </section>

      <section aria-labelledby="danger" className="rounded-2xl border border-bad/40 p-5"><h2 id="danger" className="text-lg font-semibold text-bad">Deactivate or delete your account</h2>
        <div className="mt-3 grid gap-5 sm:grid-cols-2">
          <div><h3 className="font-medium">Deactivate</h3><p className="mt-1 text-sm text-ink-2">Signs you out everywhere, pauses running workflows and stops API keys. Data is kept for 30 days. Logging in offers reactivation.</p>
            <div className="mt-3"><ConfirmDialog trigger="Deactivate account" title="Deactivate your account?"><ActionForm action={deactivateAction} submit="Deactivate" variant="danger" className="grid gap-3"><Field label="Your password" htmlFor="xp"><Input id="xp" name="password" type="password" autoComplete="current-password" required /></Field></ActionForm></ConfirmDialog></div></div>
          <div><h3 className="font-medium">Delete</h3><p className="mt-1 text-sm text-ink-2">After a 7-day grace window your workspace, workflows, runs, history and keys are removed for good. You can cancel during the window by logging in.</p>
            <div className="mt-3"><ConfirmDialog trigger="Delete account" title="Delete your account?"><ActionForm action={deleteAccountAction} submit="Schedule deletion" variant="danger" className="grid gap-3"><Field label="Your password" htmlFor="yp"><Input id="yp" name="password" type="password" autoComplete="current-password" required /></Field></ActionForm></ConfirmDialog></div></div>
        </div>
      </section>
    </div>
  )
}
