import { analyzeSpec } from './spec'
import type { AppModel, DecisionDraft, TaskDraft } from './model'

export interface ReqLite { ref: string; kind: string; statement: string; acceptance?: unknown }

/**
 * The approved requirements are the source of truth: starting from the spec analysis, entities, CSV exports and login
 * exist only if a story for them is still in the set, and constraints (currency, storage) are read from their statements.
 * Editing or deleting a requirement therefore changes the generated application.
 */
export function modelFromRequirements(spec: string, answers: Record<string, string>, reqs: ReqLite[]): AppModel {
  const base = analyzeSpec(spec, answers)
  const stories = reqs.filter((r) => r.kind === 'story').map((r) => r.statement.toLowerCase())
  const entities = base.entities.filter((e) => stories.some((s) => s.includes('delete ' + e.pluralLabel.toLowerCase())))
  const kept = entities.length ? entities : base.entities.slice(0, 1)
  const csvExport = kept.filter((e) => stories.some((s) => s.includes('export ' + e.pluralLabel.toLowerCase() + ' as csv'))).map((e) => e.name)
  const auth = stories.some((s) => s.includes('register and log in')) ? 'token' : 'none'
  const cur = reqs.map((r) => r.statement.match(/^Amounts are shown in ([A-Z]{3})\b/)?.[1]).find(Boolean)
  const store = reqs.find((r) => /^Data is kept /.test(r.statement))
  return { ...base, entities: kept, csvExport, auth, currency: cur ?? (base.currency && kept.some((e) => e.fields.some((x) => x.name === 'amount' || x.name === 'price')) ? base.currency : null), storage: store ? (/in memory/.test(store.statement) ? 'memory' : 'file') : base.storage }
}

export function proposeDecisions(m: AppModel, stack: string): DecisionDraft[] {
  return [
    { key: 'stack', value: stack, rationale: 'Constrained stack profile: fewer degrees of freedom, a known-good scaffold.' },
    { key: 'storage', value: m.storage, rationale: m.storage === 'file' ? 'A JSON file keeps data across restarts without a database server.' : 'In-memory is simplest; data is lost on restart.' },
    { key: 'id_format', value: 'uuid', rationale: 'UUIDs avoid guessable ids and need no coordination.' },
    { key: 'api_prefix', value: '/api', rationale: 'One prefix keeps the static UI and the API apart.' },
    { key: 'auth', value: m.auth, rationale: m.auth === 'token' ? 'Signed bearer tokens (HMAC) with scrypt password hashes.' : 'The spec asks for no accounts.' },
    { key: 'error_format', value: 'json {error, fields}', rationale: 'One error envelope for every route.' },
  ]
}

export interface PlanOptions { scenario: 'clean' | 'realistic'; maxTasks: number; profile?: string }

const T = (t: Omit<TaskDraft, 'params'> & { params?: Record<string, unknown> }): TaskDraft => ({ params: {}, ...t })

/** Deterministic planner: requirements -> task graph with dependencies, paired tests, scopes and requirement coverage. */
export function planTasks(m: AppModel, reqs: ReqLite[], opts: PlanOptions): TaskDraft[] {
  const anchored = opts.scenario === 'realistic'
  const py = opts.profile === 'fastapi'
  const P = py
    ? { contracts: ['app/contracts.py', 'docs/**'], data: ['app/config.py', 'app/store.py', 'app/crud.py', 'tests/test_store.py'], auth: ['app/auth.py', 'tests/test_auth.py'], entity: (n: string) => [`app/routes/${n}.py`, `tests/test_${n}.py`], csv: ['app/csv_export.py', 'app/routes/csv_routes.py', 'tests/test_csv.py'], index: 'app/routes/__init__.py', ui: ['public/**'], acceptance: ['tests/test_acceptance.py'] }
    : { contracts: ['src/contracts.ts', 'docs/**'], data: ['src/config.ts', 'src/store.ts', 'src/crud.ts', 'test/store.test.ts'], auth: ['src/auth.ts', 'test/auth.test.ts'], entity: (n: string) => [`src/routes/${n}.ts`, `test/${n}.test.ts`], csv: ['src/csv.ts', 'src/routes/csv.ts', 'test/csv.test.ts'], index: 'src/routes/index.ts', ui: ['public/**'], acceptance: ['test/acceptance.test.ts'] }
  const index = anchored ? [P.index] : []
  const refFor = (pred: (r: ReqLite) => boolean) => reqs.filter(pred).map((r) => r.ref)
  const storyRef = (needle: string) => refFor((r) => r.kind === 'story' && r.statement.toLowerCase().includes(needle))
  const nonStory = refFor((r) => (r.kind === 'constraint' || r.kind === 'nfr') && !/^Amounts are shown/.test(r.statement))
  const currency = refFor((r) => /^Amounts are shown/.test(r.statement))
  const out: TaskDraft[] = []

  out.push(T({ key: 'architecture', title: 'Define architecture, contracts and field definitions', kind: 'architecture', ownerAgent: 'architect', dependsOn: [], acceptance: ['src/contracts.ts defines every entity field', 'docs/ARCHITECTURE.md lists all decisions'], requirementRefs: reqs.map((r) => r.ref), decisionKeys: ['stack', 'api_prefix', 'auth', 'error_format', 'storage'], allowedPaths: P.contracts, estimateTokens: 2600 }))
  out.push(T({ key: 'data', title: 'Collection store, config and generic CRUD routes', kind: 'data', ownerAgent: 'implementer-data', dependsOn: ['architecture'], acceptance: ['Store persists to a JSON file when configured', 'Validation reports every bad field', 'Unit tests cover the store'], requirementRefs: nonStory, decisionKeys: ['storage', 'id_format', 'api_prefix'], allowedPaths: P.data, estimateTokens: 3400 }))
  const gate = m.auth === 'token' ? ['auth'] : []
  if (m.auth === 'token') {
    out.push(T({ key: 'auth', title: 'Registration, login and bearer-token middleware', kind: 'backend', ownerAgent: 'implementer-backend', dependsOn: ['data'], acceptance: ['Register returns a token', 'Wrong password gives 401', 'Protected routes need a token', 'Tests cover each'], requirementRefs: storyRef('register and log in'), decisionKeys: ['auth'], allowedPaths: [...P.auth, ...index], params: { anchored }, estimateTokens: 3000 }))
  }
  for (const e of m.entities) {
    out.push(T({ key: 'entity-' + e.name, title: `${e.label} API with validation and tests`, kind: 'backend', ownerAgent: 'implementer-backend', dependsOn: ['data', ...gate], acceptance: [`CRUD routes for ${e.plural}`, 'Missing required fields give 422', 'Tests carry the requirement id'], requirementRefs: storyRef('delete ' + e.pluralLabel.toLowerCase()), decisionKeys: ['api_prefix', 'id_format'], allowedPaths: [...P.entity(e.name), ...index], params: { entity: e.name, anchored }, estimateTokens: 2400 }))
  }
  const entityKeys = m.entities.map((e) => 'entity-' + e.name)
  const wired: string[] = [...gate, ...entityKeys]
  if (m.csvExport.length) {
    out.push(T({ key: 'csv', title: 'CSV export with formula-safe cells', kind: 'backend', ownerAgent: 'implementer-backend', dependsOn: ['data', ...entityKeys], acceptance: ['Header row names every field', 'Cells that look like formulas are neutralised', 'Tests cover quoting'], requirementRefs: refFor((r) => r.kind === 'story' && /as csv/i.test(r.statement)), decisionKeys: ['api_prefix'], allowedPaths: [...P.csv, ...index], params: { anchored }, estimateTokens: 2200 }))
    wired.push('csv')
  }
  if (!anchored) {
    out.push(T({ key: 'wire', title: 'Register every route module', kind: 'config', ownerAgent: 'implementer-backend', dependsOn: wired, acceptance: ['src/routes/index.ts registers auth, entities and exports'], requirementRefs: [], decisionKeys: [], allowedPaths: [P.index], estimateTokens: 900 }))
  }
  const beforeUi = anchored ? wired : ['wire']
  out.push(T({ key: 'frontend', title: 'Single-page UI for every entity', kind: 'frontend', ownerAgent: 'implementer-frontend', dependsOn: beforeUi, acceptance: ['Lists, adds and deletes each entity', m.auth === 'token' ? 'Shows a sign-in form when the API answers 401' : 'No sign-in needed', 'All data rendered as text'], requirementRefs: [...refFor((r) => r.kind === 'story'), ...currency], decisionKeys: ['api_prefix', 'auth'], allowedPaths: P.ui, estimateTokens: 3800 }))
  out.push(T({ key: 'acceptance', title: 'Acceptance tests from the approved criteria', kind: 'tests', ownerAgent: 'implementer-tests', dependsOn: [...beforeUi, 'frontend'], acceptance: ['Every criterion with a smoke check becomes a test named with its requirement id'], requirementRefs: refFor((r) => r.kind !== 'non_goal'), decisionKeys: ['api_prefix', 'auth'], allowedPaths: P.acceptance, estimateTokens: 2000 }))
  return out.slice(0, opts.maxTasks)
}

export interface PlanProblem { level: 'error' | 'warning'; message: string }

/** Validator: acyclic, known dependencies, every task has acceptance and an owner, requirement coverage, paired tests, task cap. */
export function validatePlan(tasks: { key: string; dependsOn: string[]; acceptance: string[]; ownerAgent: string; kind: string; requirementRefs: string[]; allowedPaths: string[] }[], requirements: { ref: string; kind: string }[], maxTasks = 60): PlanProblem[] {
  const problems: PlanProblem[] = []
  const keys = new Set(tasks.map((t) => t.key))
  if (tasks.length > maxTasks) problems.push({ level: 'error', message: `The plan has ${tasks.length} tasks; the limit is ${maxTasks}.` })
  if (keys.size !== tasks.length) problems.push({ level: 'error', message: 'Task keys must be unique.' })
  for (const t of tasks) {
    if (!t.acceptance.length) problems.push({ level: 'error', message: `${t.key} has no acceptance checks.` })
    if (!t.ownerAgent) problems.push({ level: 'error', message: `${t.key} has no owner agent.` })
    for (const d of t.dependsOn) if (!keys.has(d)) problems.push({ level: 'error', message: `${t.key} depends on unknown task ${d}.` })
    if (t.dependsOn.includes(t.key)) problems.push({ level: 'error', message: `${t.key} depends on itself.` })
  }
  // cycle detection (Kahn)
  const indeg = new Map(tasks.map((t) => [t.key, t.dependsOn.filter((d) => keys.has(d)).length]))
  const queue = [...indeg].filter(([, n]) => n === 0).map(([k]) => k)
  let seen = 0
  while (queue.length) {
    const k = queue.shift()!
    seen++
    for (const t of tasks) if (t.dependsOn.includes(k)) { const n = indeg.get(t.key)! - 1; indeg.set(t.key, n); if (n === 0) queue.push(t.key) }
  }
  if (seen < tasks.length) problems.push({ level: 'error', message: 'The task graph has a cycle.' })
  const covered = new Set(tasks.flatMap((t) => t.requirementRefs))
  for (const r of requirements) if (r.kind === 'story' && !covered.has(r.ref)) problems.push({ level: 'warning', message: `Requirement ${r.ref} is not covered by any task.` })
  const hasTests = (t: { allowedPaths: string[] }) => t.allowedPaths.some((p) => /^tests?\//.test(p))
  for (const t of tasks) if ((t.kind === 'backend' || t.kind === 'data') && !hasTests(t)) problems.push({ level: 'error', message: `${t.key} is a ${t.kind} task without a paired test deliverable.` })
  return problems
}

