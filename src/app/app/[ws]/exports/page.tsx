import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, Empty, PageHeader, Table } from '@/components/app/shell'
import { ActionForm } from '@/components/ui/action-form'
import { Field, Input, Select } from '@/components/ui/field'
import { StatusBadge } from '@/components/ui/status'
import { requireTenant } from '@/lib/server/session'
import { githubConnection, listExports } from '@/modules/exports'
import { listBuilds } from '@/modules/builds'
import { acceptExportAction, exportAction } from '../projects/actions'
import { timeAgo } from '@/lib/utils'

export const metadata: Metadata = { title: 'Exports' }
export const dynamic = 'force-dynamic'

export default async function Exports({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { tenant } = await requireTenant(ws, 'exports')
  const [rows, builds, gh] = await Promise.all([listExports(tenant.workspace.id), listBuilds(tenant.workspace.id, { limit: 30 }), githubConnection(tenant.workspace.id)])
  const exportable = builds.filter((b: any) => ['succeeded', 'partial'].includes(b.status))
  return (
    <>
      <PageHeader title="Exports" sub="Zip and GitHub exports. Generated code is labelled machine-generated and unreviewed until a person accepts it." />
      {tenant.can('export') && exportable.length > 0 && (
        <Card title="New export" className="mb-6">
          <ActionForm action={exportAction.bind(null, ws, exportable[0]!.id)} submit="Request export" size="sm" className="hidden">{null}</ActionForm>
          <ExportForm ws={ws} builds={exportable} github={Boolean(gh)} review={tenant.workspace.exportRequiresReview && !tenant.can('approve')} />
        </Card>
      )}
      {rows.length === 0 ? <Empty title="No exports yet">Pick a finished build above. Exports ask for your password and are recorded in the audit log with their destination.</Empty> : (
        <Table head={['Export', 'Kind', 'Status', 'Review state', 'Requested']} caption="Exports">
          {rows.map((e: any) => (
            <tr key={e.id} className="align-top"><td><span className="font-medium">{e.project_name} #{e.number}</span></td><td>{e.kind}{e.kind === 'github' && e.result ? <span className="block text-[13px] text-ink-2">{e.result.repository} (simulated)</span> : null}</td><td><StatusBadge status={e.status} /></td>
              <td className="text-[13px]">{e.human_accepted_at ? <span className="text-ok">Accepted by a person</span> : <span className="text-warn">Machine-generated, unreviewed</span>}{e.status === 'ready' && !e.human_accepted_at && tenant.can('approve') && <ActionForm action={acceptExportAction.bind(null, ws, e.id)} submit="Mark as reviewed" variant="ghost" size="sm">{null}</ActionForm>}</td>
              <td className="text-[13px] text-muted">{timeAgo(e.created_at)}{e.status === 'ready' && e.kind === 'zip' && e.has_archive && <a href={`/app/${ws}/exports/${e.id}/download`} className="ml-3 text-accent underline">Download</a>}<span className="block">{e.review_comment}</span></td></tr>
          ))}
        </Table>
      )}
      <p className="mt-4 text-[13px] text-muted">Exports expire after 24 hours. {gh ? '' : <>GitHub export needs a connection in <Link href={`/app/${ws}/settings/security`} className="text-accent underline">Security</Link> (simulated).</>}</p>
    </>
  )
}

function ExportForm({ ws, builds, github, review }: { ws: string; builds: { id: string; number: number; project_name: string; status: string }[]; github: boolean; review: boolean }) {
  return (
    <div className="grid gap-3">
      {builds.slice(0, 6).map((b) => (
        <ActionForm key={b.id} action={exportAction.bind(null, ws, b.id)} submit={`Export ${b.project_name} #${b.number}`} variant="secondary" size="sm" className="grid gap-3 rounded-xl border border-line p-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end" submitClassName="">
          <Field label="Kind" htmlFor={`k-${b.id}`}><Select id={`k-${b.id}`} name="kind"><option value="zip">Zip download</option><option value="github" disabled={!github}>GitHub{github ? '' : ' (connect first)'}</option></Select></Field>
          <Field label="Repository name" htmlFor={`r-${b.id}`}><Input id={`r-${b.id}`} name="repo" placeholder="for GitHub" /></Field>
          <Field label="Your password" htmlFor={`p-${b.id}`}><Input id={`p-${b.id}`} name="password" type="password" autoComplete="current-password" required /></Field>
          {b.status === 'partial' && <p className="text-[13px] text-warn sm:col-span-4">This build is partial: it did not fully pass verification.</p>}
          {review && <p className="text-[13px] text-muted sm:col-span-4">This workspace asks a reviewer to approve exports first.</p>}
        </ActionForm>
      ))}
    </div>
  )
}
