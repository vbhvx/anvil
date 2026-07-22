import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { DOCS, docBySlug } from '@/lib/docs/pages'

export function generateStaticParams() { return [{ slug: [] as string[] }, ...DOCS.map((d) => ({ slug: [d.slug] }))] }

export async function generateMetadata({ params }: { params: Promise<{ slug?: string[] }> }): Promise<Metadata> {
  const { slug } = await params
  const d = slug?.[0] ? docBySlug(slug[0]) : null
  return { title: d ? `${d.title} | Documentation` : 'Documentation' }
}

export default async function DocsPage({ params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params
  if (slug && slug.length > 1) notFound()
  const page = slug?.[0] ? docBySlug(slug[0]) : null
  if (slug?.[0] && !page) notFound()
  const active = page?.slug
  return (
    <>
    <div className="mx-auto grid max-w-6xl gap-8 px-4 py-12 sm:px-6 md:grid-cols-[220px_1fr]">
      <nav aria-label="Documentation" className="md:sticky md:top-24 md:self-start">
        <ul className="grid gap-0.5 text-sm">
          <li><Link href="/docs" aria-current={!active ? 'page' : undefined} className={`block rounded-lg px-3 py-1.5 hover:bg-surface-2 ${!active ? 'bg-surface-2 font-medium' : 'text-ink-2'}`}>Overview</Link></li>
          {DOCS.map((d) => <li key={d.slug}><Link href={`/docs/${d.slug}`} aria-current={active === d.slug ? 'page' : undefined} className={`block rounded-lg px-3 py-1.5 hover:bg-surface-2 ${active === d.slug ? 'bg-surface-2 font-medium' : 'text-ink-2'}`}>{d.title}</Link></li>)}
        </ul>
      </nav>
      <article className="min-w-0 max-w-3xl">
        {!page ? (
          <>
            <h1 className="text-4xl font-semibold">Documentation</h1>
            <p className="mt-3 text-lg text-ink-2">How to write a spec, steer the plan, read the reviews and the verification report, and export the result.</p>
            <ul className="mt-8 grid gap-4">{DOCS.map((d) => <li key={d.slug}><Link href={`/docs/${d.slug}`} className="font-medium text-accent underline">{d.title}</Link><p className="text-ink-2">{d.summary}</p></li>)}</ul>
          </>
        ) : (
          <>
            <h1 className="text-4xl font-semibold">{page.title}</h1>
            <p className="mt-3 text-lg text-ink-2">{page.summary}</p>
            <div className="mt-8 grid gap-6">
              {page.blocks.map((b, i) => (
                <section key={i} className="grid gap-3">
                  {b.h && <h2 className="text-xl font-semibold">{b.h}</h2>}
                  {b.p?.map((t, k) => <p key={k} className="text-ink-2">{t}</p>)}
                  {b.list && <ul className="grid list-disc gap-2 pl-5 text-ink-2">{b.list.map((t, k) => <li key={k}>{t}</li>)}</ul>}
                  {b.code && <pre className="overflow-x-auto rounded-xl border border-line bg-surface p-4 font-mono text-[12.5px] leading-6"><code>{b.code.text}</code></pre>}
                  {b.table && (
                    <div className="overflow-x-auto rounded-xl border border-line"><table className="w-full min-w-[480px] text-left text-sm"><thead className="border-b border-line bg-surface-2"><tr>{b.table.head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
                      <tbody>{b.table.rows.map((r, k) => <tr key={k} className="border-b border-line last:border-0">{r.map((c, j) => <td key={j} className={`px-3 py-2 ${j === 0 ? 'font-mono text-[12.5px]' : 'text-ink-2'}`}>{c}</td>)}</tr>)}</tbody></table></div>
                  )}
                </section>
              ))}
            </div>
          </>
        )}
      </article>
    </div>
    </>
  )
}
