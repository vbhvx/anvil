import { q } from '@/lib/db'

export interface RequirementCoverage {
  ref: string; kind: string; statement: string
  tasks: { key: string; status: string }[]
  files: string[]
  tests: { name: string; status: string }[]
  status: 'verified' | 'failing' | 'implemented' | 'uncovered' | 'not_applicable'
}

export interface BuildReport {
  requirements: RequirementCoverage[]
  coverage: { verified: number; total: number }
  checks: { name: string; status: string; durationMs: number }[]
  cost: { tokens: number; costMicros: number; sandboxSeconds: number; llmCalls: number }
  tasks: { total: number; done: number; failed: number; cancelled: number; carried: number }
  failureCategories: Record<string, number>
}

/** Requirement -> task -> file -> test traceability for one build, with the latest verification evidence. */
export async function buildReport(buildId: string): Promise<BuildReport> {
  const b = await q.one('SELECT requirement_set_id, spent_tokens, spent_cost_micros, sandbox_seconds FROM builds WHERE id=$1', [buildId])
  const reqs = await q.rows('SELECT ref, kind, statement FROM requirements WHERE set_id=$1 ORDER BY position, ref', [b.requirement_set_id])
  const tasks = await q.rows('SELECT id, key, status, requirement_refs, carried FROM tasks WHERE build_id=$1', [buildId])
  const files = await q.rows(`SELECT cs.task_id, f.path FROM change_sets cs JOIN change_set_files f ON f.change_set_id=cs.id WHERE cs.build_id=$1 AND cs.status='merged'`, [buildId])
  const run = await q.one(`SELECT id FROM sandbox_runs WHERE build_id=$1 AND purpose='verify' ORDER BY started_at DESC LIMIT 1`, [buildId])
  const checks = run ? await q.rows('SELECT id, name, status, duration_ms FROM verification_checks WHERE sandbox_run_id=$1 ORDER BY created_at', [run.id]) : []
  const tests = run ? await q.rows(`SELECT t.name, t.status, t.requirement_ref FROM test_results t JOIN verification_checks c ON c.id=t.check_id WHERE c.sandbox_run_id=$1`, [run.id]) : []
  const filesByTask = new Map<string, string[]>()
  for (const f of files) filesByTask.set(f.task_id, [...(filesByTask.get(f.task_id) ?? []), f.path])
  const out: RequirementCoverage[] = reqs.map((r) => {
    const ts = tasks.filter((t) => (t.requirement_refs as string[]).includes(r.ref))
    const tt = tests.filter((t) => t.requirement_ref === r.ref)
    const fs = [...new Set(ts.flatMap((t) => filesByTask.get(t.id) ?? []))].sort()
    let status: RequirementCoverage['status']
    if (r.kind === 'non_goal') status = 'not_applicable'
    else if (tt.some((t) => t.status === 'failed')) status = 'failing'
    else if (tt.some((t) => t.status === 'passed')) status = 'verified'
    else if (ts.some((t) => t.status === 'done')) status = 'implemented'
    else status = 'uncovered'
    return { ref: r.ref, kind: r.kind, statement: r.statement, tasks: ts.map((t) => ({ key: t.key, status: t.status })), files: fs, tests: tt.map((t) => ({ name: t.name, status: t.status })), status }
  })
  const applicable = out.filter((r) => r.status !== 'not_applicable')
  const llm = await q.one('SELECT count(*)::int AS n FROM llm_calls WHERE build_id=$1', [buildId])
  const cats = await q.rows(`SELECT category, count(*)::int AS n FROM build_events WHERE build_id=$1 AND category IS NOT NULL GROUP BY category`, [buildId])
  return {
    requirements: out,
    coverage: { verified: applicable.filter((r) => r.status === 'verified').length, total: applicable.length },
    checks: checks.map((c) => ({ name: c.name, status: c.status, durationMs: c.duration_ms })),
    cost: { tokens: Number(b.spent_tokens), costMicros: Number(b.spent_cost_micros), sandboxSeconds: b.sandbox_seconds, llmCalls: llm.n },
    tasks: { total: tasks.length, done: tasks.filter((t) => t.status === 'done').length, failed: tasks.filter((t) => t.status === 'failed').length, cancelled: tasks.filter((t) => t.status === 'cancelled').length, carried: tasks.filter((t) => t.carried).length },
    failureCategories: Object.fromEntries(cats.map((c) => [c.category, c.n])),
  }
}
