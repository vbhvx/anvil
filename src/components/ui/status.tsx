import { cn } from '@/lib/utils'
import { Check, Clock, Cross, Dash, Dot, Ring } from './icons'

type Tone = 'run' | 'ok' | 'warn' | 'bad' | 'idle' | 'info'
const TONE: Record<Tone, string> = {
  run: 'bg-accent-soft text-accent', ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn', bad: 'bg-bad-soft text-bad', idle: 'bg-surface-2 text-ink-2', info: 'bg-info-soft text-info',
}
const I = { Check, Clock, Cross, Dash, Dot, Ring }
const MAP: Record<string, { tone: Tone; label: string; icon: keyof typeof I }> = {
  planning: { tone: 'run', label: 'Planning', icon: 'Dot' }, building: { tone: 'run', label: 'Building', icon: 'Dot' }, assembling: { tone: 'run', label: 'Assembling', icon: 'Dot' },
  verifying: { tone: 'run', label: 'Verifying', icon: 'Dot' }, repairing: { tone: 'warn', label: 'Repairing', icon: 'Clock' }, running: { tone: 'run', label: 'Running', icon: 'Dot' },
  succeeded: { tone: 'ok', label: 'Succeeded', icon: 'Check' }, passed: { tone: 'ok', label: 'Passed', icon: 'Check' }, done: { tone: 'ok', label: 'Done', icon: 'Check' }, merged: { tone: 'ok', label: 'Merged', icon: 'Check' },
  approved: { tone: 'ok', label: 'Approved', icon: 'Check' }, approve: { tone: 'ok', label: 'Approve', icon: 'Check' }, ready: { tone: 'info', label: 'Ready', icon: 'Ring' }, verified: { tone: 'ok', label: 'Verified', icon: 'Check' },
  partial: { tone: 'warn', label: 'Partial', icon: 'Clock' }, implemented: { tone: 'warn', label: 'Implemented, no test', icon: 'Clock' }, request_changes: { tone: 'warn', label: 'Changes requested', icon: 'Clock' },
  in_review: { tone: 'info', label: 'In review', icon: 'Clock' }, proposed: { tone: 'info', label: 'Proposed', icon: 'Ring' }, pending_review: { tone: 'warn', label: 'Needs review', icon: 'Clock' },
  awaiting_approval: { tone: 'warn', label: 'Awaiting approval', icon: 'Clock' }, draft: { tone: 'info', label: 'Draft', icon: 'Ring' }, starting: { tone: 'run', label: 'Starting', icon: 'Dot' },
  failed: { tone: 'bad', label: 'Failed', icon: 'Cross' }, failing: { tone: 'bad', label: 'Failing', icon: 'Cross' }, rejected: { tone: 'bad', label: 'Rejected', icon: 'Cross' }, reject: { tone: 'bad', label: 'Reject', icon: 'Cross' },
  budget_exceeded: { tone: 'bad', label: 'Budget exceeded', icon: 'Cross' }, uncovered: { tone: 'bad', label: 'Not covered', icon: 'Cross' }, stale: { tone: 'warn', label: 'Stale', icon: 'Clock' },
  cancelled: { tone: 'idle', label: 'Cancelled', icon: 'Dash' }, skipped: { tone: 'idle', label: 'Skipped', icon: 'Dash' }, blocked: { tone: 'idle', label: 'Blocked', icon: 'Ring' },
  superseded: { tone: 'idle', label: 'Superseded', icon: 'Dash' }, expired: { tone: 'idle', label: 'Expired', icon: 'Dash' }, stopped: { tone: 'idle', label: 'Stopped', icon: 'Dash' },
  inconclusive: { tone: 'warn', label: 'Inconclusive', icon: 'Clock' }, not_applicable: { tone: 'idle', label: 'Not applicable', icon: 'Dash' }, paused: { tone: 'warn', label: 'Paused', icon: 'Clock' },
  open: { tone: 'info', label: 'Open', icon: 'Ring' }, closed: { tone: 'idle', label: 'Closed', icon: 'Dash' }, active: { tone: 'ok', label: 'Active', icon: 'Check' },
}

/** A state shown as icon + word + tint: never colour alone. */
export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const m = MAP[status] ?? { tone: 'idle' as Tone, label: status.replace(/_/g, ' '), icon: 'Ring' as const }
  const Icon = I[m.icon]
  return <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-[13px] font-medium', TONE[m.tone], className)}><Icon width={13} height={13} />{m.label}</span>
}
