import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { SmokeCheck, SmokeStep } from '../agents/model'
import type { ExecResult, SandboxRun } from './local'
import { lintFiles, sastFiles, summarizeIssues } from './static'

/** Named verification checks. Orchestrator code can only ask for these; there is no arbitrary shell. */
export type CheckName = 'install' | 'typecheck' | 'lint' | 'sast' | 'build' | 'test' | 'boot' | 'smoke'
export type CheckStatus = 'passed' | 'failed' | 'skipped' | 'inconclusive'

export interface TestCase { name: string; status: 'passed' | 'failed' | 'skipped'; message: string; requirementRef: string | null }
export interface CheckResult { name: CheckName; status: CheckStatus; durationMs: number; output: string; summary: Record<string, unknown>; tests: TestCase[] }

export interface VerifyTimeouts { install: number; build: number; test: number; boot: number }
export const DEFAULT_TIMEOUTS: VerifyTimeouts = { install: 120_000, build: 120_000, test: 120_000, boot: 30_000 }

const OUTPUT_CAP = 24_000
const cap = (s: string) => (s.length > OUTPUT_CAP ? s.slice(0, OUTPUT_CAP / 2) + '\n[... middle omitted ...]\n' + s.slice(-OUTPUT_CAP / 2) : s)
const anvilRoot = () => process.env.ANVIL_ROOT ?? process.cwd()

export const refFromName = (name: string): string | null => {
  const m = name.match(/(?:^|[^A-Za-z0-9])R[-_](\d{1,3})(?![0-9])/)
  return m ? `R-${m[1]}` : null
}

function parseTap(output: string): TestCase[] {
  const tests: TestCase[] = []
  for (const line of output.split('\n')) {
    const m = line.match(/^(\s*)(not ok|ok) \d+ - (.+?)(?:\s+#\s*(SKIP|TODO).*)?$/)
    if (!m || m[1]!.length > 0) continue // top-level lines only: files and suites repeat their children
    tests.push({ name: m[3]!.trim(), status: m[4] === 'SKIP' ? 'skipped' : m[2] === 'ok' ? 'passed' : 'failed', message: '', requirementRef: refFromName(m[3]!) })
  }
  return tests
}

/** Walk the TAP stream and collect leaf test points (the ones that name a requirement), at any nesting level. */
function parseTapLeaves(output: string): TestCase[] {
  const out: TestCase[] = []
  const lines = output.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/^\s*(not ok|ok) \d+ - (.+?)(?:\s+#\s*(SKIP|TODO).*)?$/)
    if (!m) continue
    const name = m[2]!.trim()
    if (/\.(test\.)?(js|ts)$/.test(name) || /^\//.test(name)) continue
    // a suite point is followed by an indented block; leaves have a duration line directly
    const nextIndent = (lines[i + 1] ?? '').match(/^(\s*)/)![1]!.length
    const curIndent = lines[i]!.match(/^(\s*)/)![1]!.length
    const isSuite = (lines[i + 1] ?? '').trim().startsWith('---') ? false : nextIndent > curIndent && /^\s*(not ok|ok) \d+ - /.test(lines[i + 1] ?? '')
    if (isSuite) continue
    let message = ''
    if (m[1] === 'not ok') {
      const err = lines.slice(i + 1, i + 25).find((l) => /error:|message:/.test(l))
      message = err ? err.replace(/^\s*(error|message):\s*/, '').replace(/^'|'$/g, '').slice(0, 300) : 'failed'
    }
    out.push({ name, status: m[3] === 'SKIP' ? 'skipped' : m[1] === 'ok' ? 'passed' : 'failed', message, requirementRef: refFromName(name) })
  }
  return out.length ? out : parseTap(output)
}

function parseUnittest(output: string): TestCase[] {
  const out: TestCase[] = []
  for (const m of output.matchAll(/^(test\w+) \(([\w.]+)\)(?:\n.*?)? \.\.\. (ok|FAIL|ERROR|skipped.*)$/gm)) {
    out.push({ name: m[1]!, status: m[3] === 'ok' ? 'passed' : m[3]!.startsWith('skipped') ? 'skipped' : 'failed', message: '', requirementRef: refFromName(m[1]!) })
  }
  return out
}

const isPy = (profile: string) => profile === 'fastapi'
const mkResult = (name: CheckName, status: CheckStatus, started: number, output: string, summary: Record<string, unknown> = {}, tests: TestCase[] = []): CheckResult => ({ name, status, durationMs: Date.now() - started, output: cap(output), summary, tests })

function fromExec(name: CheckName, started: number, r: ExecResult, ok = (x: ExecResult) => x.exitCode === 0, summary: Record<string, unknown> = {}, tests: TestCase[] = []): CheckResult {
  const status: CheckStatus = r.killReason === 'cancelled' ? 'inconclusive' : ok(r) ? 'passed' : 'failed'
  return mkResult(name, status, started, r.output + (r.killReason ? `\n[killed: ${r.killReason}]` : ''), { exitCode: r.exitCode, killReason: r.killReason, ...summary }, tests)
}

export interface VerifyInput {
  profile: string
  files: Map<string, string>
  smoke: { ref: string; text: string; check: SmokeCheck }[]
  timeouts?: Partial<VerifyTimeouts>
  onCheck?: (r: CheckResult) => Promise<void> | void
  /** Keep the app running after boot and return it (for previews). */
  keepAlive?: boolean
  isCancelled?: () => boolean
}

export interface VerifyReport { checks: CheckResult[]; allPassed: boolean; gatePassed: boolean; running?: { port: number; stop: () => Promise<void> }; smokeResults: { ref: string; text: string; id: string; passed: boolean; message: string }[] }

const tscArgs = (emit: boolean) => [join(anvilRoot(), 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json', ...(emit ? [] : ['--noEmit']), '--typeRoots', join(anvilRoot(), 'node_modules/@types'), '--types', 'node']

/** Install, typecheck, lint, sast, build, test, boot, smoke in a prepared sandbox run. */
export async function runVerification(run: SandboxRun, input: VerifyInput): Promise<VerifyReport> {
  const t: VerifyTimeouts = { ...DEFAULT_TIMEOUTS, ...input.timeouts }
  const py = isPy(input.profile)
  const checks: CheckResult[] = []
  const push = async (r: CheckResult) => { checks.push(r); await input.onCheck?.(r) }
  const skip = async (name: CheckName, why: string) => push(mkResult(name, 'skipped', Date.now(), why))
  const cancelled = () => input.isCancelled?.() ?? false
  await run.materialize(input.files)

  // install: dependency-free profiles, so install validates the manifest and runs the package manager offline.
  let s = Date.now()
  if (py) {
    const reqs = (input.files.get('requirements.txt') ?? '').split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'))
    await push(mkResult('install', reqs.length ? 'failed' : 'passed', s, reqs.length ? `Dependencies are not on the allow-list: ${reqs.join(', ')}` : 'No third-party dependencies. Nothing to install.', { dependencies: reqs.length }))
  } else {
    const pkg = input.files.get('package.json')
    let deps = 0
    try { deps = Object.keys({ ...(JSON.parse(pkg ?? '{}').dependencies ?? {}), ...(JSON.parse(pkg ?? '{}').devDependencies ?? {}) }).length } catch { /* reported below */ }
    if (!pkg) await push(mkResult('install', 'failed', s, 'package.json is missing.'))
    else if (deps) await push(mkResult('install', 'failed', s, 'Dependencies are not on the allow-list (v1 builds are dependency-free).', { dependencies: deps }))
    else await push(fromExec('install', s, await run.exec({ file: 'npm', args: ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--offline', '--no-package-lock'], timeoutMs: t.install }), undefined, { dependencies: 0 }))
  }
  if (checks[0]!.status !== 'passed' || cancelled()) {
    for (const n of ['typecheck', 'lint', 'sast', 'build', 'test', 'boot', 'smoke'] as CheckName[]) await skip(n, 'Skipped: install did not pass.')
    return finish(checks, [])
  }

  // typecheck
  s = Date.now()
  if (py) await push(fromExec('typecheck', s, await run.exec({ file: 'python3', args: ['-m', 'compileall', '-q', 'app', 'tests'], timeoutMs: t.build })))
  else if (!existsSync(join(anvilRoot(), 'node_modules/typescript/bin/tsc'))) await push(mkResult('typecheck', 'inconclusive', s, 'The TypeScript compiler is not installed on the Anvil host.'))
  else await push(fromExec('typecheck', s, await run.exec({ file: 'node', args: tscArgs(false), timeoutMs: t.build })))

  // lint and sast: static, run by Anvil over the text of the files
  s = Date.now()
  const lint = lintFiles(input.files)
  await push(mkResult('lint', lint.some((i) => i.severity !== 'low') ? 'failed' : 'passed', s, lint.length ? summarizeIssues(lint) : 'No issues.', { issues: lint.length }))
  s = Date.now()
  const sast = sastFiles(input.files)
  await push(mkResult('sast', sast.some((i) => i.severity === 'high') ? 'failed' : 'passed', s, sast.length ? summarizeIssues(sast) : 'No findings.', { findings: sast.length }))

  // build
  s = Date.now()
  if (py) await push(fromExec('build', s, await run.exec({ file: 'python3', args: ['-c', 'import app.server'], timeoutMs: t.build })))
  else await push(fromExec('build', s, await run.exec({ file: 'node', args: tscArgs(true), timeoutMs: t.build })))
  const buildOk = checks.at(-1)!.status === 'passed'

  // test
  s = Date.now()
  if (!buildOk) await skip('test', 'Skipped: the build did not pass.')
  else if (cancelled()) await skip('test', 'Skipped: cancelled.')
  else {
    const r = py
      ? await run.exec({ file: 'python3', args: ['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-v'], timeoutMs: t.test })
      : await run.exec({ file: 'node', args: ['--test', '--test-reporter=tap', 'dist/test/*.test.js'], timeoutMs: t.test })
    const tests = py ? parseUnittest(r.output) : parseTapLeaves(r.output)
    const failed = tests.filter((x) => x.status === 'failed').length
    await push(fromExec('test', s, r, (x) => x.exitCode === 0 && tests.length > 0 && failed === 0, { total: tests.length, passed: tests.filter((x) => x.status === 'passed').length, failed }, tests))
  }

  // boot
  let live: { port: number; stop: () => Promise<void> } | undefined
  const smokeResults: VerifyReport['smokeResults'] = []
  s = Date.now()
  if (!buildOk || cancelled()) { await skip('boot', 'Skipped: the build did not pass.'); await skip('smoke', 'Skipped: the app did not boot.') }
  else {
    const started = py
      ? await run.start({ file: 'python3', args: ['-m', 'app'], readyPath: '/healthz', readyTimeoutMs: t.boot })
      : await run.start({ file: 'node', args: ['dist/src/server.js'], readyPath: '/healthz', readyTimeoutMs: t.boot })
    if (!started.ok) {
      await push(mkResult('boot', 'failed', s, started.output || 'The app did not answer /healthz in time.', { reason: started.reason }))
      await skip('smoke', 'Skipped: the app did not boot.')
    } else {
      const proc = started.proc
      await push(mkResult('boot', 'passed', s, `Listening on port ${proc.port}. /healthz answered.\n${proc.logs()}`, { port: proc.port }))
      s = Date.now()
      const tests: TestCase[] = []
      for (const sc of input.smoke) {
        const r = await runSmoke(proc.port, sc.check.steps)
        smokeResults.push({ ref: sc.ref, text: sc.text, id: sc.check.id, passed: r.ok, message: r.message })
        tests.push({ name: `${sc.ref} ${sc.text}`, status: r.ok ? 'passed' : 'failed', message: r.message, requirementRef: sc.ref })
      }
      const bad = tests.filter((x) => x.status === 'failed')
      await push(mkResult('smoke', bad.length ? 'failed' : 'passed', s, tests.map((x) => `${x.status === 'passed' ? 'ok  ' : 'FAIL'} ${x.name}${x.message ? ' -- ' + x.message : ''}`).join('\n') || 'No smoke checks were derived.', { total: tests.length, failed: bad.length }, tests))
      if (input.keepAlive && !bad.length) live = { port: proc.port, stop: () => proc.stop() }
      else await proc.stop()
    }
  }
  return finish(checks, smokeResults, live)
}

function finish(checks: CheckResult[], smokeResults: VerifyReport['smokeResults'], running?: VerifyReport['running']): VerifyReport {
  const by = (n: CheckName) => checks.find((c) => c.name === n)
  const gate = ['install', 'build', 'test', 'boot'].every((n) => by(n as CheckName)?.status === 'passed')
  const allPassed = checks.every((c) => c.status === 'passed' || (c.name === 'sast' && c.status === 'skipped'))
  return { checks, allPassed, gatePassed: gate, running, smokeResults }
}

const dig = (v: any, path: string): unknown => path.split('.').reduce((a, k) => (a === undefined || a === null ? undefined : a[k]), v)
const fill = (s: string, vars: Record<string, string>) => s.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? '')

/** Execute one derived smoke check against the booted app (plain HTTP to its loopback port). */
export async function runSmoke(port: number, steps: SmokeStep[]): Promise<{ ok: boolean; message: string }> {
  const vars: Record<string, string> = { uniq: Math.random().toString(36).slice(2, 10) }
  for (const st of steps) {
    try {
      const headers: Record<string, string> = {}
      if (st.body !== undefined) headers['content-type'] = 'application/json'
      if (st.auth && vars.token) headers.authorization = 'Bearer ' + vars.token
      const res = await fetch(`http://127.0.0.1:${port}${fill(st.path, vars)}`, { method: st.method, headers, body: st.body === undefined ? undefined : fill(typeof st.body === 'string' ? st.body : JSON.stringify(st.body), vars), signal: AbortSignal.timeout(5000) })
      const text = await res.text()
      let json: unknown
      try { json = JSON.parse(text) } catch { json = undefined }
      if (res.status !== st.expectStatus) return { ok: false, message: `${st.method} ${st.path}: expected ${st.expectStatus}, got ${res.status}` }
      for (const [k, v] of Object.entries(st.expectJson ?? {})) if (JSON.stringify(dig(json, k)) !== JSON.stringify(v)) return { ok: false, message: `${st.method} ${st.path}: ${k} was not ${JSON.stringify(v)}` }
      if (st.expectText && !text.includes(st.expectText)) return { ok: false, message: `${st.method} ${st.path}: body does not contain "${st.expectText}"` }
      for (const [name, p] of Object.entries(st.save ?? {})) vars[name] = String(dig(json, p))
    } catch (e) {
      return { ok: false, message: `${st.method} ${st.path}: ${(e as Error).message}` }
    }
  }
  return { ok: true, message: '' }
}

/** Build the app in a prepared run and start it, for previews. Skips tests; returns the running process. */
export async function bootForPreview(run: SandboxRun, input: { profile: string; files: Map<string, string>; timeoutMs?: number }) {
  const py = isPy(input.profile)
  await run.materialize(input.files)
  if (!py) {
    const r = await run.exec({ file: 'node', args: tscArgs(true), timeoutMs: input.timeoutMs ?? 120_000 })
    if (r.exitCode !== 0) return { ok: false as const, output: r.output }
  }
  const started = py
    ? await run.start({ file: 'python3', args: ['-m', 'app'], readyPath: '/healthz', readyTimeoutMs: 30_000 })
    : await run.start({ file: 'node', args: ['dist/src/server.js'], readyPath: '/healthz', readyTimeoutMs: 30_000 })
  return started.ok ? { ok: true as const, proc: started.proc } : { ok: false as const, output: started.output }
}
