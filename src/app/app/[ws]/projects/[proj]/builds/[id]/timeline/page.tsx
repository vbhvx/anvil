import type { Metadata } from 'next'
import { requireTenant } from '@/lib/server/session'
import { getBuild, listEventsFor, listTasks } from '@/modules/builds'
import { StatusBadge } from '@/components/ui/status'
import { Card } from '@/components/app/shell'

export const metadata: Metadata = { title: 'Build timeline' }
export const dynamic = 'force-dynamic'

const LABEL: Record<string, string> = {
  'build.created': 'Build created', 'lease.acquired': 'Orchestrator took the build', 'architecture.started': 'Architect started', 'architecture.proposed': 'Architecture decisions proposed', 'planning.started': 'Planner started',
  'plan.proposed': 'Plan proposed', 'plan.approved': 'Plan approved', 'plan.rejected_by_validator': 'Plan rejected by the validator', 'plan.task_removed': 'Task removed from the plan', 'build.started': 'Build started', 'scaffold.committed': 'Scaffold committed',
  'task.started': 'Task started', 'task.no_changes': 'Task regenerated, nothing changed', 'changeset.proposed': 'Change set proposed', 'changeset.rejected_by_policy': 'Change set refused by policy', 'review.completed': 'Review finished', 'changeset.merged': 'Change set merged',
  'merge.conflict': 'Merge conflict', 'merge.resolution_proposed': 'Merge resolution proposed', 'merge.resolved': 'Merge resolved', 'task.failed': 'Task failed', 'task.escalated': 'Escalated to a person', 'tasks.cancelled': 'Dependent tasks cancelled',
  'tasks.finished': 'All tasks finished', 'assembly.completed': 'Assembly completed', 'verify.started': 'Verification started', 'check.completed': 'Check finished', 'verify.finished': 'Verification finished', 'repair.created': 'Repair task created',
  'repair.no_fix': 'Repair found no fix', 'build.paused': 'Paused', 'build.resumed': 'Resumed', 'build.cancelled': 'Cancelled', 'build.finished': 'Build finished', 'decision.edited': 'Decision edited', 'review.human_decision': 'Human review decision', 'recovery.replayed': 'Recovered after an orchestrator restart',
}

function detail(type: string, p: Record<string, any>): string {
  switch (type) {
    case 'plan.proposed': return `${p.tasks} tasks, about ${Number(p.estimateTokens).toLocaleString('en')} tokens${p.delta ? `; delta: ${p.delta.impacted.length} to run, ${p.delta.carried.length} carried` : ''}`
    case 'architecture.proposed': return (p.decisions as string[]).join(', ')
    case 'review.completed': return `${p.verdict.replace('_', ' ')}, round ${p.round}, ${p.findings} finding${p.findings === 1 ? '' : 's'}${p.blocking ? ` (${p.blocking} blocking)` : ''}`
    case 'changeset.proposed': return p.repair ? `repair: ${p.diagnosis}` : `round ${p.round}, ${p.files} file${p.files === 1 ? '' : 's'}`
    case 'changeset.merged': return `commit ${p.commit}${p.rebased ? ', rebased onto a newer main' : ''}`
    case 'merge.conflict': return `in ${(p.paths as string[]).join(', ')}`
    case 'task.failed': return p.message
    case 'check.completed': return `${p.check}: ${p.status}`
    case 'verify.finished': return Object.entries(p.checks as Record<string, string>).map(([k, v]) => `${k} ${v}`).join(', ')
    case 'repair.created': return `${p.task}: ${(p.failures as string[]).join(', ')} failed${p.files?.length ? ` (${p.files.join(', ')})` : ''}`
    case 'task.escalated': return (p.findings as string[]).join('; ')
    case 'build.finished': return `${p.status}${p.reason ? `: ${p.reason}` : ''}`
    case 'decision.edited': return `${p.key} = ${p.value}; regenerate ${(p.regenerate as string[]).join(', ') || 'nothing'}`
    case 'task.started': return `${p.key}${p.attempt > 1 ? `, attempt ${p.attempt}` : ''}`
    default: return ''
  }
}

export default async function Timeline({ params }: { params: Promise<{ ws: string; proj: string; id: string }> }) {
  const { ws, id } = await params
  const { tenant } = await requireTenant(ws, 'builds')
  const b = await getBuild(tenant, id)
  const [events, tasks] = await Promise.all([listEventsFor(b.id, 0, 1000), listTasks(b.id)])
  const names = new Map(tasks.map((t) => [t.id as string, t.key as string]))
  return (
    <Card title="Build log" aside={<span className="text-[13px] text-muted">{events.length} events, newest last. Failures say whose fault: model, tooling, infrastructure, user or policy.</span>}>
      <ol role="log" aria-label="Build events" className="grid max-h-[70vh] gap-0 overflow-auto">
        {events.map((e: any) => (
          <li key={e.seq} className="flex flex-wrap items-baseline gap-x-3 border-b border-line py-2 text-sm last:border-0">
            <span className="w-10 shrink-0 text-right font-mono text-[12px] text-muted tnum">{e.seq}</span>
            <span className="font-medium">{LABEL[e.type] ?? e.type}</span>
            {e.task_id && names.get(e.task_id) && <span className="rounded bg-surface-2 px-1.5 font-mono text-[12px]">{names.get(e.task_id)}</span>}
            {e.agent_ref && <span className="text-[13px] text-muted">{e.agent_ref}</span>}
            <span className="min-w-0 text-ink-2">{detail(e.type, e.payload)}</span>
            {e.category && <span className="ml-auto"><StatusBadge status="failed" className="!bg-bad-soft" /><span className="ml-1 text-[12px] text-muted">{e.category}</span></span>}
          </li>
        ))}
      </ol>
    </Card>
  )
}
