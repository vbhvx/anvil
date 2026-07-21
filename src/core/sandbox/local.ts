import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { normalizePath } from '../repo/validate'

/**
 * Sandbox service interface, with one backend: a throwaway directory plus a scrubbed child process.
 *
 * This backend is a development sandbox, NOT a security boundary. It guarantees that generated files are only ever
 * written inside one fresh temp directory, that only named binaries run, with a scrubbed environment, a hard timeout
 * (process-group kill) and an output cap, and that the directory is removed afterwards. It does not stop generated
 * code from reaching the network or other files the OS user can read. Production would plug a microVM or gVisor
 * backend in behind the same interface (SYSTEM_ARCH 3.1, 17.1).
 */

export const SANDBOX_PREFIX = 'anvil-sbx-'

export type Binary = 'node' | 'python3' | 'npm'

export interface ExecSpec { file: Binary; args: string[]; timeoutMs: number; env?: Record<string, string>; maxOutputBytes?: number }
export interface ExecResult { exitCode: number | null; output: string; durationMs: number; killReason: 'timeout' | 'output_limit' | 'cancelled' | null; truncated: boolean }

export interface RunningProcess { pid: number | undefined; port: number; logs(): string; exited(): boolean; stop(): Promise<void> }

export interface SandboxRun {
  readonly id: string
  readonly dir: string
  materialize(files: Map<string, string>): Promise<void>
  exec(spec: ExecSpec): Promise<ExecResult>
  start(spec: { file: Binary; args: string[]; env?: Record<string, string>; readyPath: string; readyTimeoutMs: number }): Promise<{ ok: true; proc: RunningProcess } | { ok: false; output: string; reason: 'exited' | 'timeout' }>
  cancel(): void
  destroy(): Promise<void>
}

export interface SandboxProvider {
  readonly id: string
  readonly isolation: 'none' | 'process' | 'vm'
  create(label: string): Promise<SandboxRun>
}

function binaryPath(b: Binary): string {
  if (b === 'node') return process.execPath
  return b
}

const SAFE_PATH = () => [process.execPath.replace(/\/[^/]+$/, ''), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin'].join(':')

export async function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)) })
  })
}

const killGroup = (child: ChildProcess, signal: NodeJS.Signals) => {
  if (child.pid === undefined) return
  try { process.kill(-child.pid, signal) } catch { try { child.kill(signal) } catch { /* already gone */ } }
}

export class LocalSandboxRun implements SandboxRun {
  private children = new Set<ChildProcess>()
  private cancelled = false
  private destroyed = false
  constructor(readonly id: string, readonly dir: string) {}

  async materialize(files: Map<string, string>): Promise<void> {
    for (const [raw, content] of files) {
      const rel = normalizePath(raw)
      const target = resolve(this.dir, rel)
      if (!target.startsWith(this.dir + sep)) throw new Error(`Refusing to write outside the sandbox: ${raw}`)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content, { flag: 'w' })
    }
  }

  private env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    return { PATH: SAFE_PATH(), HOME: this.dir, TMPDIR: this.dir, LANG: 'C.UTF-8', NODE_ENV: 'production', CI: '1', npm_config_cache: join(this.dir, '.npm-cache'), npm_config_update_notifier: 'false', ...extra }
  }

  exec(spec: ExecSpec): Promise<ExecResult> {
    const started = Date.now()
    const cap = spec.maxOutputBytes ?? 512 * 1024
    return new Promise((done) => {
      if (this.cancelled || this.destroyed) { done({ exitCode: null, output: '', durationMs: 0, killReason: 'cancelled', truncated: false }); return }
      const child = spawn(binaryPath(spec.file), spec.args, { cwd: this.dir, env: this.env(spec.env), detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      this.children.add(child)
      let out = '', size = 0, truncated = false
      let reason: ExecResult['killReason'] = null
      const take = (b: Buffer) => {
        size += b.length
        if (size <= cap) out += b.toString('utf8')
        else if (!truncated) { truncated = true; reason = 'output_limit'; killGroup(child, 'SIGKILL') }
      }
      child.stdout!.on('data', take)
      child.stderr!.on('data', take)
      const timer = setTimeout(() => { reason = reason ?? 'timeout'; killGroup(child, 'SIGKILL') }, spec.timeoutMs)
      const finish = (code: number | null) => {
        clearTimeout(timer)
        this.children.delete(child)
        killGroup(child, 'SIGKILL') // anything the process left behind
        done({ exitCode: reason ? null : code, output: out + (truncated ? '\n[output truncated]' : ''), durationMs: Date.now() - started, killReason: this.cancelled && !reason ? 'cancelled' : reason, truncated })
      }
      child.once('error', (e) => { out += String(e); finish(127) })
      child.once('close', finish)
    })
  }

  async start(spec: { file: Binary; args: string[]; env?: Record<string, string>; readyPath: string; readyTimeoutMs: number }) {
    const port = await freePort()
    const child = spawn(binaryPath(spec.file), spec.args, { cwd: this.dir, env: this.env({ PORT: String(port), ...(spec.env ?? {}) }), detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    this.children.add(child)
    let logs = ''
    let exited = false
    const cap = (s: string) => { logs = (logs + s).slice(-64 * 1024) }
    child.stdout!.on('data', (b: Buffer) => cap(b.toString('utf8')))
    child.stderr!.on('data', (b: Buffer) => cap(b.toString('utf8')))
    child.once('close', () => { exited = true })
    child.once('error', (e) => { cap(String(e)); exited = true })
    const proc: RunningProcess = {
      pid: child.pid, port, logs: () => logs, exited: () => exited,
      stop: async () => { if (!exited) { killGroup(child, 'SIGTERM'); await new Promise((r) => setTimeout(r, 100)); if (!exited) killGroup(child, 'SIGKILL') } this.children.delete(child) },
    }
    const deadline = Date.now() + spec.readyTimeoutMs
    while (Date.now() < deadline) {
      if (exited) return { ok: false as const, output: logs, reason: 'exited' as const }
      try {
        const r = await fetch(`http://127.0.0.1:${port}${spec.readyPath}`, { signal: AbortSignal.timeout(1000) })
        if (r.status < 500) return { ok: true as const, proc }
      } catch { /* not listening yet */ }
      await new Promise((r) => setTimeout(r, 120))
    }
    await proc.stop()
    return { ok: false as const, output: logs, reason: 'timeout' as const }
  }

  cancel() {
    this.cancelled = true
    for (const c of this.children) killGroup(c, 'SIGKILL')
  }

  async destroy() {
    if (this.destroyed) return
    this.destroyed = true
    for (const c of this.children) killGroup(c, 'SIGKILL')
    await removeSandboxDir(this.dir)
  }
}

/** Only ever deletes a directory this module created: inside the OS temp dir and carrying the sandbox prefix. */
export async function removeSandboxDir(dir: string): Promise<void> {
  const real = await realpath(dir).catch(() => null)
  if (!real) return
  const tmp = await realpath(tmpdir())
  if (!real.startsWith(tmp + sep) || !real.split(sep).pop()!.startsWith(SANDBOX_PREFIX)) throw new Error(`Refusing to remove a directory that is not a sandbox: ${dir}`)
  await rm(real, { recursive: true, force: true })
}

export class LocalSandboxProvider implements SandboxProvider {
  readonly id = 'local-process'
  readonly isolation = 'none' as const
  async create(label: string): Promise<SandboxRun> {
    const dir = await realpath(await mkdtemp(join(tmpdir(), SANDBOX_PREFIX)))
    return new LocalSandboxRun(label, dir)
  }
}
