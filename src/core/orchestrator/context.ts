import type { Tx } from '@/lib/db'
import type { ContextPack } from '../agents/protocol'
import { inScope } from '../repo/validate'
import { snapshot } from '../repo/store'

/**
 * Shared project context. Each agent turn gets a deterministic pack: architecture decisions as immutable constraints,
 * the requirements, the files the task names, interface files, a repo map and the diffs of the tasks it depends on.
 * Whole repositories are never sent; oversized files are cut with an elision marker.
 */

export const MAX_FILE_CHARS = 8000
export const MAX_PACK_CHARS = 80_000
const INTERFACE_FILES = ['src/contracts.ts', 'src/config.ts', 'app/contracts.py', 'app/config.py', 'docs/ARCHITECTURE.md']
const CONVENTIONS = 'Follow the architecture decisions exactly. Keep sources dependency-free. Start every source file with the machine-generated banner. Render user data as text. Name tests after the requirement they cover (R-n).'

export interface BuildContextInput {
  tx: Tx
  repoId: string
  project: { name: string; stackProfile: string; spec: string }
  answers: Record<string, string>
  buildId: string
  projectId: string
  requirementSetId: string
  head: string | null
  task?: { id: string; key: string; allowedPaths: string[]; dependsOn: string[]; requirementRefs: string[] }
  extraPaths?: string[]
  maxChars?: number
}

export async function buildContext(i: BuildContextInput): Promise<ContextPack> {
  const dec = await i.tx.rows(`SELECT key, value FROM architecture_decisions WHERE project_id=$1 AND status='active' AND (build_id IS NULL OR build_id=$2) ORDER BY created_at`, [i.projectId, i.buildId])
  const decisions: Record<string, string> = {}
  for (const d of dec) decisions[d.key] = d.value
  const reqs = await i.tx.rows('SELECT ref, kind, statement, acceptance FROM requirements WHERE set_id=$1 ORDER BY position, ref', [i.requirementSetId])
  const snap = i.head ? await snapshot(i.repoId, i.head, i.tx) : new Map<string, string>()
  const files: Record<string, string> = {}
  const elided: string[] = []
  let total = 0
  const budget = i.maxChars ?? MAX_PACK_CHARS
  const add = (path: string) => {
    const c = snap.get(path)
    if (c === undefined || path in files) return
    let body = c
    if (body.length > MAX_FILE_CHARS) { body = body.slice(0, MAX_FILE_CHARS) + `\n/* ... ${c.length - MAX_FILE_CHARS} characters elided ... */\n`; elided.push(path) }
    if (total + body.length > budget) { elided.push(path + ' (dropped: pack full)'); return }
    total += body.length
    files[path] = body
  }
  const wanted: string[] = []
  if (i.task) for (const p of snap.keys()) if (inScope(p, i.task.allowedPaths)) wanted.push(p)
  for (const p of i.extraPaths ?? []) wanted.push(p)
  for (const p of INTERFACE_FILES) wanted.push(p)
  for (const p of [...new Set(wanted)].sort()) add(p)

  const dependencyDiffs: ContextPack['dependencyDiffs'] = []
  if (i.task?.dependsOn.length) {
    const rows = await i.tx.rows(
      `SELECT t.key, cs.summary, array_agg(f.path ORDER BY f.path) AS paths FROM tasks t
         JOIN change_sets cs ON cs.task_id=t.id AND cs.status='merged'
         JOIN change_set_files f ON f.change_set_id=cs.id
        WHERE t.build_id=$1 AND t.key = ANY($2) GROUP BY t.key, cs.summary, cs.created_at ORDER BY cs.created_at`,
      [i.buildId, i.task.dependsOn],
    )
    for (const r of rows) dependencyDiffs.push({ taskKey: r.key, summary: r.summary, paths: r.paths })
  }
  const repoMap = [...snap.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([p, c]) => {
    const syms = [...c.matchAll(/^(?:export\s+(?:async\s+)?(?:function|class|const|interface)\s+(\w+)|def\s+(\w+)|class\s+(\w+))/gm)].map((m) => m[1] ?? m[2] ?? m[3]).slice(0, 8)
    return `${p} (${c.split('\n').length} lines)${syms.length ? ': ' + syms.join(', ') : ''}`
  })
  return {
    project: { name: i.project.name, stackProfile: i.project.stackProfile, spec: i.project.spec, answers: i.answers },
    decisions,
    requirements: reqs.map((r) => ({ ref: r.ref, kind: r.kind, statement: r.statement, acceptance: r.acceptance })),
    conventions: CONVENTIONS,
    files, repoMap, dependencyDiffs, elided,
  }
}
