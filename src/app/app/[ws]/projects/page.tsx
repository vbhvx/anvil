import type { Metadata } from 'next'
import Link from 'next/link'
import { PageHeader, Table, Empty } from '@/components/app/shell'
import { LinkButton } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status'
import { requireTenant } from '@/lib/server/session'
import { listProjects } from '@/modules/projects'
import { timeAgo } from '@/lib/utils'

export const metadata: Metadata = { title: 'Projects' }
export const dynamic = 'force-dynamic'

export default async function Projects({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { tenant } = await requireTenant(ws, 'projects')
  const rows = await listProjects(tenant.workspace.id)
  return (
    <>
      <PageHeader title="Projects" sub="One project is one application: a spec, its requirements, a plan, builds and a repository.">{tenant.can('edit_spec') && <LinkButton href={`/app/${ws}/projects/new`}>New project</LinkButton>}</PageHeader>
      {rows.length === 0 ? (
        <Empty title="No projects yet">Paste a spec or upload a Markdown file, answer a few questions and Anvil proposes the requirements. <Link href="/explore" className="text-accent underline">Browse a sample first</Link>.</Empty>
      ) : (
        <Table head={['Project', 'Stack', 'Builds', 'Last build', 'Created']} caption="Projects">
          {rows.map((p: any) => (
            <tr key={p.id}><td><Link href={`/app/${ws}/projects/${p.slug}/spec`} className="font-medium text-accent hover:underline">{p.name}</Link></td><td className="text-ink-2">{p.stack_profile === 'fastapi' ? 'FastAPI + Python' : 'Next.js + TypeScript'}</td><td className="tnum">{p.builds}</td><td>{p.last_build_status ? <StatusBadge status={p.last_build_status} /> : <span className="text-muted">none</span>}</td><td className="text-[13px] text-muted">{timeAgo(p.created_at)}</td></tr>
          ))}
        </Table>
      )}
    </>
  )
}
