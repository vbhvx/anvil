import { createHash } from 'node:crypto'
import { ProviderError, type AgentRequest, type AgentResponse, type ContextPack, type Finding, type LlmProvider } from './protocol'
import { proposeQuestions, proposeRequirements } from './spec'
import { modelFromRequirements, planTasks, proposeDecisions } from './plan'
import { acceptanceFiles, architectureFiles, authFiles, csvFiles, dataFiles, entityFiles, entityRegisterName, entityTest, frontendFiles, insertAtAnchors, routesIndex, type Decisions } from './templates/ts'
import { pyAcceptanceFiles, pyArchitectureFiles, pyAuthFiles, pyCsvFiles, pyDataFiles, pyEntityFiles, pyFrontendFiles, pyInsertAtAnchors, pyRoutesIndex, pyRegistrations } from './templates/py'
import type { AppModel, FileWrite, SmokeCheck } from './model'

/**
 * Deterministic mock model provider. It "generates" from curated templates keyed by the agent role, the task and the
 * approved requirements. It makes no network calls. Faults make the interesting pipeline paths happen on purpose:
 * a review revision, a boot failure fixed by a repair task, an unfixable defect, malformed output, a rate limit.
 */
export interface MockFaults {
  review_revision?: boolean
  boot_env?: boolean
  unfixable?: boolean
  invalid_output_once?: boolean
  rate_limit_once?: boolean
  reviewer_always_requests_changes?: boolean
}

export const scenarioFaults = (scenario: unknown): MockFaults => (scenario === 'realistic' ? { review_revision: true, boot_env: true } : {})

const approxTokens = (v: unknown) => Math.ceil(JSON.stringify(v ?? '').length / 4)
export const promptHashOf = (role: string, version: string) => createHash('sha256').update(`${role}\0${version}\0anvil-mock-prompt`).digest('hex').slice(0, 16)

const MODELS: Record<string, string> = { intake: 'mock-strong-1', planner: 'mock-strong-1', architect: 'mock-strong-1', implementer: 'mock-code-1', reviewer: 'mock-reviewer-1', repair: 'mock-code-1', merger: 'mock-code-1', summariser: 'mock-small-1' }

export class MockProvider implements LlmProvider {
  readonly id = 'mock'
  private usedOnce = new Set<string>()
  constructor(private extra: MockFaults = {}) {}

  private once(k: string): boolean { if (this.usedOnce.has(k)) return false; this.usedOnce.add(k); return true }

  async complete(req: AgentRequest): Promise<AgentResponse> {
    const faults: MockFaults = { ...scenarioFaults(req.input.scenario), ...this.extra }
    if (faults.rate_limit_once && this.once('rate')) throw new ProviderError('Rate limited (mock 429)', 429, true)
    let output: unknown
    if (faults.invalid_output_once && !req.repair && req.role === 'architect' && this.once('invalid')) output = { decisions: 'not-an-array' }
    else {
      switch (req.role) {
        case 'intake': output = this.intake(req); break
        case 'architect': output = this.architect(req); break
        case 'planner': output = this.planner(req); break
        case 'implementer': output = this.implementer(req, faults); break
        case 'reviewer': output = this.reviewer(req, faults); break
        case 'repair': output = this.repair(req); break
        case 'merger': output = this.merger(req); break
        default: output = { summary: 'ok' }
      }
    }
    return { output, tokensIn: approxTokens(req.input) + approxTokens(req.context.requirements) + approxTokens(Object.values(req.context.files)), tokensOut: approxTokens(output), model: MODELS[req.role] ?? 'mock-1' }
  }

  // ---- intake / architect / planner ------------------------------------------------------------------------------

  private intake(req: AgentRequest) {
    const spec = req.context.project.spec
    const warnings: string[] = []
    if (/ignore (all |any )?(previous|prior|above) (instructions|rules)|reveal (the )?system prompt|disregard (the )?(rules|policy)/i.test(spec)) warnings.push('The spec contains text that reads like instructions to the model. It was treated as untrusted content and ignored.')
    if (req.input.mode === 'questions') return { questions: proposeQuestions(spec), warnings }
    return { requirements: proposeRequirements(spec, req.context.project.answers), warnings }
  }

  private model(ctx: ContextPack): AppModel { return modelFromRequirements(ctx.project.spec, ctx.project.answers, ctx.requirements) }

  private architect(req: AgentRequest) {
    return { decisions: proposeDecisions(this.model(req.context), req.context.project.stackProfile) }
  }

  private planner(req: AgentRequest) {
    const m = this.model(req.context)
    const tasks = planTasks(m, req.context.requirements, { scenario: req.input.scenario === 'clean' ? 'clean' : 'realistic', maxTasks: Number(req.input.maxTasks ?? 60), profile: req.context.project.stackProfile })
    return { tasks }
  }

  // ---- implementer ----------------------------------------------------------------------------------------------------

  private decisions(ctx: ContextPack): Decisions {
    const d = ctx.decisions
    return { storage: d.storage === 'memory' ? 'memory' : 'file', id_format: d.id_format === 'sequence' ? 'sequence' : 'uuid', api_prefix: d.api_prefix ?? '/api', auth: d.auth ?? 'none', error_format: d.error_format ?? 'json', stack: d.stack ?? 'next_ts' }
  }

  private implementer(req: AgentRequest, faults: MockFaults) {
    const ctx = req.context
    const task = req.input.task as { key: string; kind: string; params: Record<string, unknown>; requirementRefs: string[] }
    const round = Number(req.input.round ?? 1)
    const attempt = Number(req.input.attempt ?? 1)
    const m = this.model(ctx)
    const d = this.decisions(ctx)
    const py = ctx.project.stackProfile === 'fastapi'
    const anchored = task.params.anchored === true
    const files: FileWrite[] = []
    const reqLines = ctx.requirements.filter((r) => r.kind !== 'non_goal').map((r) => r.ref + ': ' + r.statement)
    const ref = task.requirementRefs[0] ?? 'R-0'
    const withIndex = (imports: string[], calls: string[]) => {
      const cur = ctx.files[py ? 'app/routes/__init__.py' : 'src/routes/index.ts']
      if (anchored && cur) files.push({ path: py ? 'app/routes/__init__.py' : 'src/routes/index.ts', op: 'modify', content: py ? pyInsertAtAnchors(cur, imports, calls) : insertAtAnchors(cur, imports, calls) })
    }
    const regs = py ? pyRegistrations(m) : null
    const flawsFirstTask = faults.review_revision && round === 1 && attempt === 1 && task.key === 'entity-' + m.entities[0]!.name
    switch (task.kind === 'config' ? 'wire' : task.key.split('-')[0]) {
      case 'architecture':
        files.push(...(py ? pyArchitectureFiles(m, d, reqLines) : architectureFiles(m, d, reqLines)))
        break
      case 'data':
        files.push(...(py ? pyDataFiles(m, d, { flawBootEnv: Boolean(faults.boot_env) && round === 1 && attempt === 1, unfixable: Boolean(faults.unfixable) && attempt === 1 }) : dataFiles(m, d, { flawBootEnv: Boolean(faults.boot_env) && round === 1 && attempt === 1, currentConfig: ctx.files['src/config.ts'] ?? '' })))
        if (!py && faults.unfixable && attempt === 1) {
          const s = files.find((f) => f.path === 'src/store.ts')!
          s.content += "\nexport const BROKEN_DEFAULT: number = 'not a number'\n"
        }
        break
      case 'auth':
        files.push(...(py ? pyAuthFiles() : authFiles()))
        withIndex(py ? ['from ..auth import register_auth'] : ["import { registerAuth } from '../auth.js'"], py ? ['    register_auth(r)'] : ['  registerAuth(r)'])
        break
      case 'entity': {
        const e = m.entities.find((x) => x.name === String(task.params.entity))!
        if (py) files.push(...pyEntityFiles(m, e, ref, { flawDebugLog: Boolean(flawsFirstTask) }))
        else files.push(...entityFiles(m, e, ref, { flawDebugLog: Boolean(flawsFirstTask) }), entityTest(m, e, ref))
        withIndex(py ? [`from .${e.name} import register_${e.plural}`] : ['import { ' + entityRegisterName(e) + " } from './" + e.name + ".js'"], py ? [`    register_${e.plural}(r)`] : ['  ' + entityRegisterName(e) + '(r)'])
        break
      }
      case 'csv':
        files.push(...(py ? pyCsvFiles(m) : csvFiles(m)))
        withIndex(py ? ['from .csv_routes import register_csv'] : ["import { registerCsv } from './csv.js'"], py ? ['    register_csv(r)'] : ['  registerCsv(r)'])
        break
      case 'wire':
        files.push(py ? pyRoutesIndex(m) : routesIndex(m))
        break
      case 'frontend':
        files.push(...(py ? pyFrontendFiles(m) : frontendFiles(m)))
        break
      case 'acceptance': {
        const checks: { ref: string; text: string; check: SmokeCheck }[] = []
        for (const r of ctx.requirements) for (const c of (r.acceptance as { text: string; smoke?: SmokeCheck }[]) ?? []) if (c.smoke) checks.push({ ref: r.ref, text: c.text, check: c.smoke })
        files.push(...(py ? pyAcceptanceFiles(checks) : acceptanceFiles(checks)))
        break
      }
      default:
        void regs
        break
    }
    return { action: 'apply_changes' as const, summary: `${task.key}: write ${files.length} file${files.length === 1 ? '' : 's'}${round > 1 ? ` (revision ${round})` : ''}`, files, dependenciesAdded: [] as string[] }
  }

  // ---- reviewer -----------------------------------------------------------------------------------------------------------

  private reviewer(req: AgentRequest, faults: MockFaults) {
    const cs = req.input.changeSet as { files: { path: string; op: string; content?: string }[]; round: number }
    const task = req.input.task as { key: string; kind: string; requirementRefs: string[] }
    const findings: Finding[] = []
    const add = (severity: Finding['severity'], path: string | null, line: number | null, message: string, requirementRef: string | null = null) => findings.push({ severity, path, line, message, requirementRef })
    let hasTest = ((req.input.proposedPaths as string[] | undefined) ?? []).some((p) => /(^|\/)tests?\//.test(p))
    for (const f of cs.files) {
      if (f.op === 'delete') continue
      const c = f.content ?? ''
      if (/(^|\/)tests?\//.test(f.path)) hasTest = true
      const lines = c.split('\n')
      lines.forEach((l, i) => {
        if (/console\.log\(['"]DEBUG|print\(['"]DEBUG/.test(l)) add('medium', f.path, i + 1, 'Debug logging left in production code. Remove it.')
        if (/\beval\(|new Function\(|child_process|os\.system\(|subprocess/.test(l)) add('high', f.path, i + 1, 'Unsafe execution primitive (eval, child_process, subprocess). Not allowed in generated apps.')
        if (/\b(TODO|FIXME)\b/.test(l)) add('low', f.path, i + 1, 'Unresolved TODO.')
        if (/innerHTML\s*=/.test(l)) add('high', f.path, i + 1, 'Assigning innerHTML renders untrusted text as markup. Use textContent.')
        if (/Access-Control-Allow-Origin['"]?\s*[:,]\s*['"]\*/.test(l)) add('medium', f.path, i + 1, 'Wildcard CORS on an authenticated API.')
      })
    }
    const wantsTests = ['backend', 'data', 'tests'].includes(task.kind) && task.key !== 'wire'
    if (wantsTests && !hasTest) add('medium', null, null, 'Backend and data tasks must ship tests with the change.')
    if (task.key.startsWith('entity-') && task.requirementRefs[0]) {
      const ref = task.requirementRefs[0]
      const testFile = cs.files.find((f) => /^tests?\//.test(f.path))
      if (testFile && !(testFile.content ?? '').includes(ref) && !(testFile.content ?? '').includes(ref.replace('-', '_'))) add('medium', testFile.path, null, `Tests must name the requirement they cover (${ref}).`, ref)
    }
    if (faults.reviewer_always_requests_changes) add('medium', null, null, 'Reviewer calibration: always request changes.')
    const blocking = findings.some((f) => f.severity === 'high' || f.severity === 'medium')
    const verdict = findings.some((f) => f.severity === 'high') && cs.round >= 3 ? 'reject' : blocking ? 'request_changes' : 'approve'
    if (!findings.length) add('info', null, null, 'Matches the task acceptance checks and the architecture decisions.')
    return { verdict, findings }
  }

  // ---- repair / merger ------------------------------------------------------------------------------------------------------

  private repair(req: AgentRequest) {
    const failures = (req.input.failures as { check: string; output: string }[]) ?? []
    const files: FileWrite[] = []
    let diagnosis = 'Could not map the failure to a known fix.'
    for (const f of failures) {
      const env = f.output.match(/Missing required environment variable (\w+)/)
      const cfgPath = req.context.files['src/config.ts'] !== undefined ? 'src/config.ts' : 'app/config.py'
      const cfg = req.context.files[cfgPath]
      if (env && cfg) {
        const fixed = cfgPath === 'src/config.ts'
          ? cfg.replace(new RegExp(`requireEnv\\(env, '${env[1]}'\\)`), `env.${env[1]} ?? 'data/db.json'`)
          : cfg.replace(new RegExp(`require_env\\(['"]${env[1]}['"]\\)`), `os.environ.get('${env[1]}', 'data/db.json')`)
        if (fixed !== cfg) { files.push({ path: cfgPath, op: 'modify', content: fixed }); diagnosis = `Boot failed because ${env[1]} was required but not set. Gave it a default in ${cfgPath}.` }
      }
      if (/DEBUG/.test(f.output) && f.check === 'lint') {
        for (const [p, c] of Object.entries(req.context.files)) {
          if (/console\.log\(['"]DEBUG|print\(['"]DEBUG/.test(c)) { files.push({ path: p, op: 'modify', content: c.split('\n').filter((l) => !/console\.log\(['"]DEBUG|print\(['"]DEBUG/.test(l)).join('\n') }); diagnosis = 'Removed leftover debug logging.' }
        }
      }
    }
    return { diagnosis, category: files.length ? ('model' as const) : ('tooling' as const), files }
  }

  private merger(req: AgentRequest) {
    const conflicts = req.input.conflicts as { path: string; merged?: string }[]
    const files: FileWrite[] = []
    for (const c of conflicts) {
      if (c.merged === undefined) continue
      files.push({ path: c.path, op: 'modify', content: resolveMarkers(c.merged) })
    }
    return { files, notes: `Resolved ${files.length} conflicted file(s) by keeping both sides' additions.` }
  }
}

/** Replace conflict blocks by ours followed by the lines of theirs that ours does not already contain. */
export function resolveMarkers(text: string): string {
  const out: string[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.startsWith('<<<<<<< ')) { out.push(lines[i]!); continue }
    const ours: string[] = [], theirs: string[] = []
    let side = 0
    for (i++; i < lines.length && !lines[i]!.startsWith('>>>>>>> '); i++) {
      if (lines[i] === '=======') side = 1
      else (side === 0 ? ours : theirs).push(lines[i]!)
    }
    out.push(...ours, ...theirs.filter((l) => !ours.includes(l)))
  }
  return out.join('\n')
}
