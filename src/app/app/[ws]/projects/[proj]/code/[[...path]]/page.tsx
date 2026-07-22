import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, Empty } from '@/components/app/shell'
import { requireTenant } from '@/lib/server/session'
import { getProject } from '@/modules/projects'
import { commitLog, listDir, readFile } from '@/modules/code'
import { isDomainError } from '@/lib/errors'
import { timeAgo } from '@/lib/utils'

export const metadata: Metadata = { title: 'Code' }
export const dynamic = 'force-dynamic'

export default async function Code({ params, searchParams }: { params: Promise<{ ws: string; proj: string; path?: string[] }>; searchParams: Promise<{ ref?: string }> }) {
  const { ws, proj, path } = await params
  const { ref = 'main' } = await searchParams
  const { tenant } = await requireTenant(ws, `projects/${proj}/code`)
  const project = await getProject(tenant, proj)
  if (!project.repoId) return <Empty title="No repository">It is created with the project.</Empty>
  const base = `/app/${ws}/projects/${proj}/code`
  const p = (path ?? []).map(decodeURIComponent).join('/')
  const q = ref === 'main' ? '' : `?ref=${encodeURIComponent(ref)}`
  try {
    const log = await commitLog(project.repoId, ref, 25)
    const file = p ? await readFile(project.repoId, ref, p) : null
    const dir = !file || file.kind === 'missing' ? await listDir(project.repoId, ref, p) : null
    const commit = file?.commit ?? dir!.commit
    return (
      <div className="grid gap-5 lg:grid-cols-[1fr_300px]">
        <div className="grid min-w-0 content-start gap-4">
          <p role="note" className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">Machine-generated code, unreviewed until a person accepts an export. Shown as text only; nothing here is executed by Anvil.</p>
          <nav aria-label="Path" className="flex flex-wrap items-center gap-1 font-mono text-[13px]"><Link href={`${base}${q}`} className="text-accent underline">{project.slug}</Link>{p.split('/').filter(Boolean).map((seg, i, a) => <span key={i} className="flex items-center gap-1"><span aria-hidden>/</span>{i < a.length - 1 ? <Link href={`${base}/${a.slice(0, i + 1).join('/')}${q}`} className="text-accent underline">{seg}</Link> : <span>{seg}</span>}</span>)}<span className="ml-3 text-muted">at {commit.hash.slice(0, 10)}</span></nav>
          {file && file.kind === 'file' ? (
            <Card><div className="overflow-x-auto"><table className="diff w-full border-collapse font-mono text-[12px] leading-5"><tbody>{file.content.split('\n').map((l, i) => <tr key={i} id={`L${i + 1}`}><td className="ln"><a href={`#L${i + 1}`} className="hover:text-accent">{i + 1}</a></td><td className="whitespace-pre">{l}</td></tr>)}</tbody></table></div></Card>
          ) : dir && dir.entries.length > 0 ? (
            <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">{dir.entries.map((e) => <li key={e.path}><Link href={`${base}/${e.path}${q}`} className="flex items-center gap-3 px-4 py-2 hover:bg-surface-2"><span className="w-10 text-[12px] text-muted">{e.type === 'dir' ? 'dir' : 'file'}</span><span className="font-mono">{e.name}</span></Link></li>)}</ul>
          ) : <Empty title={p ? 'Nothing at that path' : 'The repository is empty'}>{p ? 'The file may not exist at this commit.' : 'The scaffold is committed when a build starts.'}</Empty>}
        </div>
        <Card title="Commits">
          <ol className="grid gap-3">{log.map((c) => <li key={c.hash} className="text-sm"><Link href={`${base}${p ? '/' + p : ''}?ref=${c.hash.slice(0, 12)}`} className="font-mono text-[12px] text-accent underline">{c.hash.slice(0, 10)}</Link><p className="line-clamp-2 text-ink-2">{c.message.split('\n')[0]}</p><p className="text-[12px] text-muted">{c.authorRef} · {timeAgo(c.createdAt)}</p></li>)}</ol>
        </Card>
      </div>
    )
  } catch (e) {
    if (isDomainError(e)) return <Empty title="Not found">{e.message}</Empty>
    throw e
  }
}
