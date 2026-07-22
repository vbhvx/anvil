import type { Metadata } from 'next'
import { Card, Empty, Table } from '@/components/app/shell'
import { StatusBadge } from '@/components/ui/status'
import { requireTenant } from '@/lib/server/session'
import { getBuild, getBuildReport, getVerification } from '@/modules/builds'
import { ReqChip } from '../../../spec/requirements'
import { formatDuration } from '@/lib/utils'

export const metadata: Metadata = { title: 'Verification' }
export const dynamic = 'force-dynamic'

export default async function Verification({ params }: { params: Promise<{ ws: string; proj: string; id: string }> }) {
  const { ws, proj, id } = await params
  const { tenant } = await requireTenant(ws, 'builds')
  const b = await getBuild(tenant, id)
  const [runs, report] = await Promise.all([getVerification(b.id), getBuildReport(b.id)])
  if (!runs.length) return <Empty title="Not verified yet">The build is assembled, then installed, type-checked, built, tested, booted and smoke-tested in a sandbox.</Empty>
  return (
    <div className="grid gap-5">
      <p role="note" className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink-2">A build is <strong>succeeded</strong> only when every check passes, including install, build, a test run with at least one test, and a clean app boot. Otherwise it is <strong>partial</strong>, with the evidence below. The sandbox in this build is a temp directory with scrubbed child processes, not a security boundary.</p>
      {runs.map((r, i) => (
        <Card key={r.run.id} title={i === 0 ? 'Latest verification' : `Earlier attempt ${runs.length - i}`} aside={<StatusBadge status={r.run.status} />}>
          <Table head={['Check', 'Result', 'Time', 'Evidence']} caption="Verification checks">
            {r.checks.map((c: any) => (
              <tr key={c.id} className="align-top"><td className="font-mono text-[13px]">{c.name}</td><td><StatusBadge status={c.status} /></td><td className="tnum text-[13px]">{formatDuration(c.duration_ms)}</td>
                <td><details><summary className="cursor-pointer text-[13px] text-accent">{c.tests.length ? `${c.tests.filter((t: any) => t.status === 'passed').length} of ${c.tests.length} tests passed` : 'Output'}</summary>
                  {c.tests.length > 0 && <ul className="mt-2 grid gap-1 text-[13px]">{c.tests.map((t: any, k: number) => <li key={k} className="flex flex-wrap items-baseline gap-2"><StatusBadge status={t.status} />{t.requirement_ref && <ReqChip ws={ws} proj={proj} refId={t.requirement_ref} />}<span className="text-ink-2">{t.name}</span>{t.message && <span className="text-bad">{t.message}</span>}</li>)}</ul>}
                  <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-bg p-3 font-mono text-[12px]">{c.output || '(no output)'}</pre></details></td></tr>
            ))}
          </Table>
        </Card>
      ))}
      <Card title="Requirement coverage" aside={<span className="text-sm text-ink-2">{report.coverage.verified} of {report.coverage.total} verified by a passing test</span>}>
        <Table head={['Requirement', 'Tasks', 'Files', 'Tests', 'Status']} caption="Traceability: requirement to task to file to test">
          {report.requirements.filter((r) => r.kind !== 'non_goal').map((r) => (
            <tr key={r.ref} id={r.ref} className="align-top"><td><ReqChip ws={ws} proj={proj} refId={r.ref} /><span className="mt-1 block text-[13px] text-ink-2">{r.statement}</span></td><td className="font-mono text-[12px]">{r.tasks.map((t) => t.key).join(', ') || 'none'}</td><td className="font-mono text-[12px] text-ink-2">{r.files.slice(0, 4).join(', ')}{r.files.length > 4 ? ` +${r.files.length - 4}` : ''}</td><td className="tnum text-[13px]">{r.tests.filter((t) => t.status === 'passed').length} passed{r.tests.some((t) => t.status === 'failed') ? `, ${r.tests.filter((t) => t.status === 'failed').length} failed` : ''}</td><td><StatusBadge status={r.status} /></td></tr>
          ))}
        </Table>
      </Card>
    </div>
  )
}
