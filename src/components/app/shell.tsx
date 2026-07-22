import Link from 'next/link'
import { Wordmark } from '@/components/brand'
import { Bell } from '@/components/ui/icons'
import { ActionForm } from '@/components/ui/action-form'
import { SidebarNav } from './nav'
import type { User } from '@/modules/identity'
import { listWorkspacesForUser, type Tenant } from '@/modules/workspaces'
import { unreadCount } from '@/modules/notifications'
import { reviewCount } from '@/modules/reviews'
import { resendBannerAction } from '@/app/app/[ws]/actions'

export async function AppShell({ user, tenant, children }: { user: User; tenant: Tenant; children: React.ReactNode }) {
  const [workspaces, unread, reviews] = await Promise.all([listWorkspacesForUser(user.id), unreadCount(user.id), tenant.can('approve') ? reviewCount(tenant.workspace.id) : Promise.resolve(0)])
  const slug = tenant.workspace.slug
  return (
    <div className="min-h-dvh md:grid md:grid-cols-[232px_1fr]">
      <aside className="hidden border-r border-line bg-surface md:block">
        <div className="sticky top-0 grid max-h-dvh gap-6 overflow-y-auto p-4">
          <Wordmark href={`/app/${slug}/dashboard`} />
          <SidebarNav slug={slug} unread={unread} reviews={reviews} />
        </div>
      </aside>
      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex flex-wrap items-center gap-3 border-b border-line bg-[color-mix(in_srgb,var(--bg)_92%,transparent)] px-4 py-2.5 backdrop-blur sm:px-6">
          <details className="relative md:hidden">
            <summary className="flex h-9 cursor-pointer list-none items-center rounded-lg border border-line-strong px-3 text-sm font-medium [&::-webkit-details-marker]:hidden">Menu</summary>
            <div className="absolute left-0 mt-2 w-60 rounded-xl border border-line bg-surface p-3 shadow-lift"><SidebarNav slug={slug} unread={unread} reviews={reviews} /></div>
          </details>
          <details className="relative">
            <summary className="flex h-9 cursor-pointer list-none items-center gap-2 rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium [&::-webkit-details-marker]:hidden"><span className="max-w-[10rem] truncate">{tenant.workspace.name}</span><span aria-hidden className="text-muted">v</span><span className="sr-only">Switch workspace</span></summary>
            <ul className="absolute left-0 mt-2 grid w-64 gap-0.5 rounded-xl border border-line bg-surface p-2 shadow-lift">
              {workspaces.map((w) => <li key={w.id}><Link href={`/app/${w.slug}/dashboard`} aria-current={w.slug === slug ? 'true' : undefined} className="flex items-center justify-between rounded-lg px-3 py-2 text-sm hover:bg-surface-2"><span className="truncate">{w.name}</span><span className="text-[12px] text-muted">{w.role}</span></Link></li>)}
              <li className="border-t border-line pt-1"><Link href="/onboarding/workspace" className="block rounded-lg px-3 py-2 text-sm text-accent hover:bg-surface-2">Workspace setup</Link></li>
            </ul>
          </details>
          <span className="hidden rounded-md bg-surface-2 px-2 py-1 text-[12px] text-ink-2 sm:inline">{tenant.role}</span>
          <div className="ml-auto flex items-center gap-1">
            <Link href={`/app/${slug}/inbox`} className="inline-flex h-9 items-center rounded-lg px-3 text-sm text-ink-2 hover:bg-surface-2">Inbox</Link>
            <Link href={`/app/${slug}/notifications`} className="relative inline-flex size-9 items-center justify-center rounded-lg hover:bg-surface-2" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}><Bell width={18} height={18} />{unread > 0 && <span aria-hidden className="absolute right-1 top-1 size-2 rounded-full bg-accent" />}</Link>
            <details className="relative">
              <summary className="flex h-9 cursor-pointer list-none items-center rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium [&::-webkit-details-marker]:hidden"><span className="max-w-[8rem] truncate">{user.name}</span></summary>
              <div className="absolute right-0 mt-2 grid w-52 gap-0.5 rounded-xl border border-line bg-surface p-2 shadow-lift">
                <p className="truncate px-3 py-1 text-[13px] text-muted">{user.email}</p>
                <Link href={`/app/${slug}/profile`} className="rounded-lg px-3 py-2 text-sm hover:bg-surface-2">Profile</Link>
                <Link href={`/app/${slug}/settings/security`} className="rounded-lg px-3 py-2 text-sm hover:bg-surface-2">Security</Link>
                <form action="/logout" method="post"><button className="w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-2">Log out</button></form>
              </div>
            </details>
          </div>
        </header>
        {!user.emailVerified && (
          <div role="region" aria-label="Email verification" className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-warn-soft px-4 py-2 text-sm text-warn sm:px-6">
            <p className="font-medium">Verify your email to create projects and start builds.</p>
            <ActionForm action={resendBannerAction} submit="Resend the link" variant="ghost" size="sm" className="flex items-center">{null}</ActionForm>
          </div>
        )}
        {tenant.workspace.status === 'paused' && <p className="border-b border-line bg-bad-soft px-4 py-2 text-sm text-bad sm:px-6">This workspace is paused: builds are held and API keys are off.</p>}
        <main id="main" className="mx-auto max-w-6xl px-4 py-8 sm:px-6">{children}</main>
      </div>
    </div>
  )
}

export function PageHeader({ title, children, sub }: { title: string; sub?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0"><h1 className="text-2xl font-semibold sm:text-3xl">{title}</h1>{sub && <div className="mt-1 text-ink-2">{sub}</div>}</div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

export function Card({ title, children, className, aside }: { title?: string; children: React.ReactNode; className?: string; aside?: React.ReactNode }) {
  return (
    <section className={`rounded-2xl border border-line bg-surface p-5 ${className ?? ''}`}>
      {(title || aside) && <div className="mb-3 flex items-center justify-between gap-3">{title && <h2 className="text-base font-semibold">{title}</h2>}{aside}</div>}
      {children}
    </section>
  )
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="rounded-2xl border border-dashed border-line-strong p-8 text-center"><p className="font-medium">{title}</p>{children && <div className="mx-auto mt-2 max-w-md text-sm text-ink-2">{children}</div>}</div>
}

export function Table({ head, children, caption }: { head: string[]; children: React.ReactNode; caption?: string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full min-w-[560px] text-left text-sm">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead className="border-b border-line bg-surface-2"><tr>{head.map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody className="[&>tr]:border-b [&>tr]:border-line [&>tr:last-child]:border-0 [&_td]:px-3 [&_td]:py-2.5">{children}</tbody>
      </table>
    </div>
  )
}
