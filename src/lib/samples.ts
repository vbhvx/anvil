import { proposeRequirements, analyzeSpec } from '@/core/agents/spec'
import { modelFromRequirements, planTasks, proposeDecisions } from '@/core/agents/plan'
import type { RequirementDraft, TaskDraft } from '@/core/agents/model'
import { entityFiles } from '@/core/agents/templates/ts'
import { unifiedDiff } from '@/core/repo/diff'

/**
 * Explore samples. The requirements, decisions and task graph are produced by the same planner code the product runs;
 * the build log and the report are a recorded transcript of a mock-model build (labelled as such on the page).
 */
export interface Sample {
  slug: string; name: string; spec: string; summary: string
  requirements: RequirementDraft[]
  decisions: { key: string; value: string; rationale: string }[]
  tasks: TaskDraft[]
  log: { seq: number; type: string; text: string }[]
  report: { status: 'succeeded'; tests: number; checks: { name: string; status: string; ms: number }[]; coverage: string; repairCycles: number; reviewRevisions: number; tokens: number; costUsd: string }
}

const SPECS: { slug: string; name: string; summary: string; spec: string; answers: Record<string, string> }[] = [
  { slug: 'invoice-tracker', name: 'Invoice tracker', summary: 'Login, clients, invoices and a CSV export.', spec: 'Invoice tracker with login, CRUD for clients and invoices, and CSV export.', answers: { auth_method: 'token', storage: 'file', currency: 'USD', roles: 'user', csv_columns: 'all_fields' } },
  { slug: 'reading-list', name: 'Reading list', summary: 'Books to read, no accounts.', spec: 'Reading list. CRUD for books. No login.', answers: { auth_method: 'none', storage: 'file', roles: 'user' } },
  { slug: 'expense-log', name: 'Expense log', summary: 'Expenses with a CSV export for the accountant.', spec: 'Expense log with login, CRUD for expenses, CSV export.', answers: { auth_method: 'token', storage: 'memory', currency: 'EUR', roles: 'user', csv_columns: 'all_fields' } },
]

function build(s: (typeof SPECS)[number]): Sample {
  const requirements = proposeRequirements(s.spec, s.answers)
  const refs = requirements.map((r) => ({ ref: r.ref, kind: r.kind, statement: r.statement }))
  const m = modelFromRequirements(s.spec, s.answers, refs)
  const tasks = planTasks(m, refs, { scenario: 'realistic', maxTasks: 60, profile: 'next_ts' })
  const decisions = proposeDecisions(m, 'next_ts')
  const first = tasks.find((t) => t.key.startsWith('entity-'))
  const tests = 1 + 3 + (m.auth === 'token' ? 2 : 0) + m.entities.length * 2 + (m.csvExport.length ? 3 : 0) + requirements.reduce((n, r) => n + r.acceptance.filter((a) => a.smoke).length, 0)
  const log: Sample['log'] = []
  let n = 0
  const add = (type: string, text: string) => log.push({ seq: ++n, type, text })
  add('build.created', 'Requirements v1 approved; build #1 created')
  add('architecture.proposed', decisions.map((d) => `${d.key}=${d.value}`).join(', '))
  add('plan.proposed', `${tasks.length} tasks, estimate ${tasks.reduce((x, t) => x + t.estimateTokens, 0).toLocaleString('en')} tokens`)
  add('plan.approved', 'Approved by a builder')
  add('scaffold.committed', 'Known-good baseline from the TypeScript template')
  for (const t of tasks) {
    add('task.started', `${t.key} (${t.ownerAgent})`)
    if (t === first) { add('review.completed', `${t.key}: changes requested, debug logging left in src/routes (round 1)`); add('review.completed', `${t.key}: approved (round 2)`) }
    else add('review.completed', `${t.key}: approved (round 1)`)
    add('changeset.merged', t.key)
    if (t.key === 'entity-' + (m.entities[1]?.name ?? '')) add('merge.conflict', 'both entity tasks added a line at the same place in src/routes/index.ts; merge task resolved it')
  }
  add('verify.started', 'install, typecheck, lint, sast, build, test, boot, smoke')
  add('verify.finished', 'boot failed: Missing required environment variable DATA_FILE')
  add('repair.created', 'repair-1: give DATA_FILE a default in src/config.ts')
  add('verify.started', 'second attempt')
  add('build.finished', 'succeeded')
  const checks = ['install', 'typecheck', 'lint', 'sast', 'build', 'test', 'boot', 'smoke'].map((name, i) => ({ name, status: 'passed', ms: [210, 1300, 4, 3, 1250, 480, 330, 90][i]! }))
  return { slug: s.slug, name: s.name, spec: s.spec, summary: s.summary, requirements, decisions, tasks, log, report: { status: 'succeeded', tests, checks, coverage: `${requirements.filter((r) => r.kind !== 'non_goal').length} of ${requirements.filter((r) => r.kind !== 'non_goal').length}`, repairCycles: 1, reviewRevisions: 1, tokens: tasks.reduce((x, t) => x + t.estimateTokens, 0) * 2, costUsd: '0.31' } }
}

export const SAMPLES: Sample[] = SPECS.map(build)
export const sampleBySlug = (slug: string) => SAMPLES.find((s) => s.slug === slug)

/** A real diff for the landing page: the file the entity task writes for `client`, as a change set against the scaffold. */
export function sampleDiff() {
  const m = analyzeSpec(SPECS[0]!.spec, SPECS[0]!.answers)
  const file = entityFiles(m, m.entities[0]!, 'R-1', { flawDebugLog: true })[0]!
  const fixed = entityFiles(m, m.entities[0]!, 'R-1', { flawDebugLog: false })[0]!
  return { path: file.path, lines: unifiedDiff(file.content ?? '', fixed.content ?? '').lines }
}
