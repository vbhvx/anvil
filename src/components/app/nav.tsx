'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'

const MAIN = [['Dashboard', 'dashboard'], ['Projects', 'projects'], ['Builds', 'builds'], ['Reviews', 'reviews'], ['Previews', 'previews'], ['Exports', 'exports'], ['Analytics', 'analytics'], ['Audit', 'audit']] as const
const PERSONAL = [['Notifications', 'notifications'], ['Inbox', 'inbox']] as const

export function SidebarNav({ slug, unread, reviews }: { slug: string; unread: number; reviews: number }) {
  const path = usePathname()
  const item = (href: string, label: string, badge?: number) => {
    const active = path === href || path.startsWith(`${href}/`)
    return (
      <li key={href}>
        <Link href={href} aria-current={active ? 'page' : undefined} className={cn('flex items-center justify-between rounded-lg px-3 py-2 text-sm', active ? 'bg-accent-soft font-medium text-accent' : 'text-ink-2 hover:bg-surface-2 hover:text-ink')}>
          {label}
          {badge ? <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-ink tnum"><span className="sr-only">{badge} waiting: </span>{badge}</span> : null}
        </Link>
      </li>
    )
  }
  return (
    <nav aria-label="Workspace" className="grid gap-4">
      <ul className="grid gap-0.5">{MAIN.map(([l, p]) => item(`/app/${slug}/${p}`, l, p === 'reviews' ? reviews : undefined))}</ul>
      <ul className="grid gap-0.5 border-t border-line pt-4">{PERSONAL.map(([l, p]) => item(`/app/${slug}/${p}`, l, p === 'notifications' ? unread : undefined))}</ul>
      <ul className="grid gap-0.5 border-t border-line pt-4">{item(`/app/${slug}/profile`, 'Profile')}{item(`/app/${slug}/settings/account`, 'Settings')}</ul>
    </nav>
  )
}
