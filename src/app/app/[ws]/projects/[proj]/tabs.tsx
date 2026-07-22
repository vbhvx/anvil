'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

const TABS = [['spec', 'Spec'], ['plan', 'Plan'], ['builds', 'Build'], ['code', 'Code'], ['preview', 'Preview'], ['settings', 'Settings']] as const

export function ProjectTabs({ base }: { base: string }) {
  const path = usePathname()
  return (
    <nav aria-label="Project" className="flex flex-wrap gap-1 border-b border-line pb-2">
      {TABS.map(([k, l]) => {
        const href = `${base}/${k}`
        const on = path === href || path.startsWith(`${href}/`)
        return <Link key={k} href={href} aria-current={on ? 'page' : undefined} className={`rounded-lg px-3 py-1.5 text-sm ${on ? 'bg-accent-soft font-medium text-accent' : 'text-ink-2 hover:bg-surface-2'}`}>{l}</Link>
      })}
    </nav>
  )
}
