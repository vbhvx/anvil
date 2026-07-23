import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalSandboxProvider, removeSandboxDir, SANDBOX_PREFIX, type SandboxRun } from '@/core/sandbox/local'
import { lintFiles, sastFiles } from '@/core/sandbox/static'
import { runSmoke, runVerification, refFromName } from '@/core/sandbox/verify'
import { scaffoldFiles } from '@/core/agents/templates/ts'
import { analyzeSpec } from '@/core/agents/spec'
import { GENERATED_BANNER } from '@/core/agents/model'

const provider = new LocalSandboxProvider()
const runs: SandboxRun[] = []
const make = async () => { const r = await provider.create('t'); runs.push(r); return r }
afterEach(async () => { for (const r of runs.splice(0)) await r.destroy() })

describe('local sandbox', () => {
  it('works only inside a fresh temp directory, and cleans it up', async () => {
    const r = await make()
    expect(r.dir.includes(SANDBOX_PREFIX)).toBe(true)
    expect(r.dir.split('/').pop()!.startsWith(SANDBOX_PREFIX)).toBe(true)
    await r.materialize(new Map([['src/a.txt', 'hi'], ['deep/er/b.txt', 'yo']]))
    expect(readFileSync(join(r.dir, 'deep/er/b.txt'), 'utf8')).toBe('yo')
    const dir = r.dir
    await r.destroy()
    expect(existsSync(dir)).toBe(false)
  })
  it('refuses to write outside the workspace', async () => {
    const r = await make()
    for (const bad of ['../escape.txt', '/tmp/abs.txt', 'a/../../b', '.git/hooks/x', 'x\\y']) await expect(r.materialize(new Map([[bad, 'x']]))).rejects.toThrow()
    expect(existsSync(join(r.dir, '..', 'escape.txt'))).toBe(false)
  })
  it('refuses to delete a directory that is not a sandbox', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'not-a-sandbox-'))
    await writeFile(join(outside, 'keep.txt'), 'x')
    await expect(removeSandboxDir(outside)).rejects.toThrow(/not a sandbox/)
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true)
  })
  it('scrubs the environment: host secrets never reach generated code', async () => {
    process.env.ANVIL_TEST_SECRET = 'top-secret-value'
    const r = await make()
    await r.materialize(new Map([['p.js', 'console.log(JSON.stringify({ secret: process.env.ANVIL_TEST_SECRET ?? null, db: process.env.DATABASE_URL ?? null, pepper: process.env.SESSION_PEPPER ?? null, home: process.env.HOME, cwd: process.cwd() }))']]))
    const out = await r.exec({ file: 'node', args: ['p.js'], timeoutMs: 10_000 })
    delete process.env.ANVIL_TEST_SECRET
    const seen = JSON.parse(out.output.trim())
    expect(seen).toMatchObject({ secret: null, db: null, pepper: null })
    expect(seen.home).toBe(r.dir)
    expect(seen.cwd).toBe(r.dir)
  })
  it('kills a runaway process group at the timeout and reports why', async () => {
    const r = await make()
    await r.materialize(new Map([['spin.js', "require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }); setInterval(() => {}, 1000)"]]))
    const t0 = Date.now()
    const out = await r.exec({ file: 'node', args: ['spin.js'], timeoutMs: 700 })
    expect(out.killReason).toBe('timeout')
    expect(out.exitCode).toBeNull()
    expect(Date.now() - t0).toBeLessThan(5000)
  })
  it('caps output and kills a chatty process', async () => {
    const r = await make()
    await r.materialize(new Map([['loud.js', "setInterval(() => process.stdout.write('x'.repeat(65536)), 1)"]]))
    const out = await r.exec({ file: 'node', args: ['loud.js'], timeoutMs: 20_000, maxOutputBytes: 100_000 })
    expect(out.killReason).toBe('output_limit')
    expect(out.truncated).toBe(true)
    expect(out.output.length).toBeLessThan(200_000)
  })
  it('cancel kills what is running', async () => {
    const r = await make()
    await r.materialize(new Map([['wait.js', 'setInterval(() => {}, 1000)']]))
    const p = r.exec({ file: 'node', args: ['wait.js'], timeoutMs: 30_000 })
    setTimeout(() => r.cancel(), 300)
    expect((await p).killReason).toBe('cancelled')
  })
})

describe('static checks never run code', () => {
  it('lint wants the banner and no debug output; sast flags unsafe primitives and secrets', () => {
    const files = new Map([
      ['src/a.ts', "console.log('DEBUG x')"],
      ['src/ok.ts', `// ${GENERATED_BANNER}\nexport const a = 1`],
      ['src/b.ts', `// ${GENERATED_BANNER}\neval('1')\nel.innerHTML = x\nconst k = "AKIAABCDEFGHIJKLMNOP"`],
      ['public/app.js', 'whatever'],
      ['src/empty.ts', ''],
    ])
    expect(lintFiles(files).map((i) => `${i.path}:${i.rule}`).sort()).toEqual(['src/a.ts:machine-generated-banner', 'src/a.ts:no-debug-output'])
    expect(sastFiles(files).map((i) => i.rule).sort()).toEqual(['no-eval', 'no-innerhtml', 'secret'])
  })
})

describe('verification of a real generated app', () => {
  const m = analyzeSpec('Notes app. CRUD for notes. No login.')
  const base = () => new Map(scaffoldFiles(m).map((f) => [f.path, f.content ?? '']))

  it('a scaffold installs, type-checks, builds, tests and boots; smoke checks hit the running app', async () => {
    const r = await make()
    const report = await runVerification(r, {
      profile: 'next_ts', files: base(),
      smoke: [
        { ref: 'R-8', text: 'health', check: { id: 'h', steps: [{ method: 'GET', path: '/healthz', expectStatus: 200, expectJson: { status: 'ok' } }] } },
        { ref: 'R-9', text: 'nope', check: { id: 'n', steps: [{ method: 'GET', path: '/healthz', expectStatus: 500 }] } },
      ],
    })
    const status = Object.fromEntries(report.checks.map((c) => [c.name, c.status]))
    expect(status).toMatchObject({ install: 'passed', typecheck: 'passed', lint: 'passed', sast: 'passed', build: 'passed', test: 'passed', boot: 'passed', smoke: 'failed' })
    expect(report.gatePassed).toBe(true)
    expect(report.allPassed).toBe(false)
    const tests = report.checks.find((c) => c.name === 'test')!.tests
    expect(tests.length).toBeGreaterThan(0)
    expect(tests[0]!.requirementRef).toBe('R-0')
    expect(report.smokeResults.map((s) => s.passed)).toEqual([true, false])
  })
  it('a type error fails typecheck and build, skips test and boot, and carries the compiler message', async () => {
    const r = await make()
    const files = base()
    files.set('src/bad.ts', `// ${GENERATED_BANNER}\nexport const x: number = 'nope'\n`)
    const report = await runVerification(r, { profile: 'next_ts', files, smoke: [] })
    const by = Object.fromEntries(report.checks.map((c) => [c.name, c]))
    expect(by.typecheck!.status).toBe('failed')
    expect(by.typecheck!.output).toContain('src/bad.ts')
    expect(by.build!.status).toBe('failed')
    expect(by.test!.status).toBe('skipped')
    expect(by.boot!.status).toBe('skipped')
    expect(report.gatePassed).toBe(false)
  })
  it('an app that exits at startup fails boot with its stderr as evidence', async () => {
    const r = await make()
    const files = base()
    files.set('src/config.ts', `// ${GENERATED_BANNER}\nexport interface Config { port: number; dataFile: string | null }\nexport function loadConfig(): Config { throw new Error('Missing required environment variable DATA_FILE') }\n`)
    files.set('test/health.test.ts', `// ${GENERATED_BANNER}\nimport test from 'node:test'\ntest('R-0 placeholder', () => {})\n`)
    files.set('test/helpers.ts', `// ${GENERATED_BANNER}\nexport const x = 1\n`)
    const report = await runVerification(r, { profile: 'next_ts', files, smoke: [], timeouts: { boot: 8000 } })
    const boot = report.checks.find((c) => c.name === 'boot')!
    expect(boot.status).toBe('failed')
    expect(boot.output).toContain('DATA_FILE')
  })
  it('a dependency is refused: v1 builds are dependency-free', async () => {
    const r = await make()
    const files = base()
    files.set('package.json', JSON.stringify({ name: 'x', dependencies: { 'left-pad': '1.0.0' } }))
    const report = await runVerification(r, { profile: 'next_ts', files, smoke: [] })
    expect(report.checks[0]).toMatchObject({ name: 'install', status: 'failed' })
    expect(report.checks.slice(1).every((c) => c.status === 'skipped')).toBe(true)
  })
  it('smoke steps save and template values, check json and text, and report the first mismatch', async () => {
    const r = await make()
    await r.materialize(base())
    await r.exec({ file: 'node', args: [join(process.cwd(), 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json', '--typeRoots', join(process.cwd(), 'node_modules/@types'), '--types', 'node'], timeoutMs: 60_000 })
    const live = await r.start({ file: 'node', args: ['dist/src/server.js'], readyPath: '/healthz', readyTimeoutMs: 15_000 })
    expect(live.ok).toBe(true)
    if (!live.ok) return
    const port = live.proc.port
    expect(await runSmoke(port, [{ method: 'GET', path: '/healthz', expectStatus: 200, expectJson: { status: 'ok' }, save: { s: 'status' } }, { method: 'GET', path: '/healthz?x={{s}}', expectStatus: 200, expectText: 'ok' }])).toEqual({ ok: true, message: '' })
    expect((await runSmoke(port, [{ method: 'GET', path: '/nope', expectStatus: 200 }])).message).toMatch(/expected 200, got 404/)
    expect((await runSmoke(port, [{ method: 'GET', path: '/healthz', expectStatus: 200, expectJson: { status: 'bad' } }])).ok).toBe(false)
    await live.proc.stop()
    expect(refFromName('R-12 creates it')).toBe('R-12')
    expect(refFromName('test_R_3_x')).toBe('R-3')
    expect(refFromName('nothing')).toBeNull()
  })
})
