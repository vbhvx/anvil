import Link from 'next/link'
import { PageHeader } from '@/components/app/shell'
import { StatusBadge } from '@/components/ui/status'
import { requireTenant } from '@/lib/server/session'
import { getProject } from '@/modules/projects'
import { q } from '@/lib/db'
import { ProjectTabs } from './tabs'
import { notFound } from 'next/navigation'
import { isDomainError } from '@/lib/errors'

export const dynamic = 'force-dynamic'

export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ ws: string; proj: string }> }) {
  const { ws, proj } = await params
  const { tenant } = await requireTenant(ws, `projects/${proj}`)
  const project = await getProject(tenant, proj).catch((e) => { if (isDomainError(e)) notFound(); throw e })
  const last = await q.one('SELECT status, number FROM builds WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1', [project.id])
  return (
    <>
      <PageHeader title={project.name} sub={<span className="inline-flex flex-wrap items-center gap-2"><Link href={`/app/${ws}/projects`} className="text-accent underline">Projects</Link><span aria-hidden>/</span><span>{project.stackProfile === 'fastapi' ? 'FastAPI + Python' : 'Next.js + TypeScript'}</span>{last && <><span aria-hidden>·</span><span>Build #{last.number}</span><StatusBadge status={last.status} /></>}</span>} />
      <ProjectTabs base={`/app/${ws}/projects/${project.slug}`} />
      <div className="mt-6">{children}</div>
    </>
  )
}
