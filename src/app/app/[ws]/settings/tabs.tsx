'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

const TABS = [['account', 'Account'], ['members', 'Members and roles'], ['billing', 'Billing and plan'], ['security', 'Security'], ['support', 'Help and support']] as const
export function SettingsTabs({ ws }: { ws: string }) {
  const path = usePathname()
  return (
    <nav aria-label="Settings" className="flex flex-wrap gap-1 border-b border-line pb-2">
      {TABS.map(([k, l]) => { const href = `/app/${ws}/settings/${k}`; const on = path.startsWith(href); return <Link key={k} href={href} aria-current={on ? 'page' : undefined} className={`rounded-lg px-3 py-1.5 text-sm ${on ? 'bg-accent-soft font-medium text-accent' : 'text-ink-2 hover:bg-surface-2'}`}>{l}</Link> })}
    </nav>
  )
}
