import Link from 'next/link'

export function Mark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="var(--accent)" /><path d="M6 13h17.5c1.6 0 2.5 1 2.5 2.2 0 1.6-1.4 2.3-3 2.3H19l-1.6 3.2H20V24H11v-4.3h2.6L12 17.5H9.2C7.4 17.5 6 16 6 13Z" fill="var(--accent-ink)" /></svg>
  )
}
export function Wordmark({ href = '/' }: { href?: string }) {
  return <Link href={href} className="inline-flex items-center gap-2 text-[17px] font-semibold tracking-tight"><Mark />Anvil</Link>
}
