import Link from 'next/link'
import { LinkButton } from '@/components/ui/button'
import { Wordmark } from '@/components/brand'
import { optionalAuth } from '@/lib/server/session'

const LINKS = [['Explore', '/explore'], ['Pricing', '/pricing'], ['Documentation', '/docs'], ['About', '/about'], ['Contact', '/contact']] as const

export async function MarketingNav() {
  const auth = await optionalAuth()
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-[color-mix(in_srgb,var(--bg)_90%,transparent)] backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-6 px-4 sm:px-6">
        <Wordmark />
        <nav aria-label="Main" className="hidden items-center gap-0.5 md:flex">
          {LINKS.map(([l, h]) => <Link key={h} href={h} className="rounded-lg px-3 py-2 text-sm text-ink-2 hover:bg-surface-2 hover:text-ink">{l}</Link>)}
        </nav>
        <div className="flex items-center gap-2">
          {auth ? <LinkButton href="/app" size="sm">Open Anvil</LinkButton> : (
            <>
              <LinkButton href="/login" variant="secondary" size="sm">Log in</LinkButton>
              <LinkButton href="/signup" size="sm">Sign up</LinkButton>
            </>
          )}
          <details className="relative md:hidden">
            <summary className="flex h-8 cursor-pointer list-none items-center rounded-lg border border-line-strong px-3 text-[13px] font-medium [&::-webkit-details-marker]:hidden">Menu</summary>
            <div className="absolute right-0 mt-2 grid w-56 gap-1 rounded-xl border border-line bg-surface p-2 shadow-lift">
              {LINKS.map(([l, h]) => <Link key={h} href={h} className="rounded-lg px-3 py-2.5 text-sm hover:bg-surface-2">{l}</Link>)}
            </div>
          </details>
        </div>
      </div>
    </header>
  )
}

export function MarketingFooter() {
  const cols = [
    ['Product', [['Explore', '/explore'], ['Pricing', '/pricing'], ['Documentation', '/docs'], ['API reference', '/docs/api-reference']]],
    ['Company', [['About', '/about'], ['Contact', '/contact']]],
    ['Account', [['Sign up', '/signup'], ['Log in', '/login'], ['Reset password', '/forgot-password']]],
  ] as const
  return (
    <footer className="border-t border-line">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-[1.5fr_repeat(3,1fr)]">
        <div className="max-w-xs"><Wordmark /><p className="mt-3 text-sm text-ink-2">A spec in, a reviewed and verified app out. Every file labelled machine-generated.</p></div>
        {cols.map(([title, links]) => (
          <nav key={title} aria-label={title}>
            <p className="text-sm font-semibold">{title}</p>
            <ul className="mt-3 grid gap-2">{links.map(([l, h]) => <li key={h}><Link href={h} className="text-sm text-ink-2 hover:text-ink">{l}</Link></li>)}</ul>
          </nav>
        ))}
      </div>
      <p className="border-t border-line px-4 py-5 text-center text-[13px] text-muted sm:px-6">Anvil is a reference build. The model is a deterministic mock, billing is simulated (no payment is taken) and email goes to a development outbox.</p>
    </footer>
  )
}

export function EndCta({ title = 'Turn your first spec into an app', body = 'Free to start. Paste a spec, answer a few questions and watch the build.' }: { title?: string; body?: string }) {
  return (
    <section className="border-t border-line bg-surface-2">
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-4 py-14 sm:px-6 md:flex-row md:items-center">
        <div className="max-w-xl"><h2 className="text-2xl font-semibold sm:text-3xl">{title}</h2><p className="mt-2 text-ink-2">{body}</p></div>
        <div className="flex gap-3"><LinkButton href="/signup" size="lg">Sign up</LinkButton><LinkButton href="/login" size="lg" variant="secondary">Log in</LinkButton></div>
      </div>
    </section>
  )
}
