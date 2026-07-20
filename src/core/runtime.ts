import { q } from '@/lib/db'
import { LocalSandboxProvider, type SandboxProvider } from './sandbox/local'
import { MockProvider } from './agents/mock'
import type { LlmProvider } from './agents/protocol'
import { runBuild, type RunOutcome } from './orchestrator/runner'
import { orphanedBuilds } from './orchestrator/lease'

/**
 * Process-wide wiring: which model provider and sandbox backend are in use, and the in-process runner registry.
 * The only model provider is the deterministic mock (no AI API is ever called); the interface is what a real adapter
 * would implement. The orchestrator can also run as its own process (scripts/orchestrator.ts): the lease decides who runs.
 */
interface RuntimeState { running: Map<string, Promise<RunOutcome>>; provider?: LlmProvider; sandbox?: SandboxProvider }
type G = typeof globalThis & { __anvil?: RuntimeState }
const g = globalThis as G
const state = (): RuntimeState => (g.__anvil ??= { running: new Map() })

export const getProvider = (): LlmProvider => (state().provider ??= new MockProvider())
export const getSandbox = (): SandboxProvider => (state().sandbox ??= new LocalSandboxProvider())
export function setRuntime(p: { provider?: LlmProvider; sandbox?: SandboxProvider }) { const s = state(); if (p.provider) s.provider = p.provider; if (p.sandbox) s.sandbox = p.sandbox }

/** Start (or continue) a build in this process. At most one runner per build per process; the DB lease covers other processes. */
export function kickBuild(buildId: string): Promise<RunOutcome> {
  const s = state()
  const existing = s.running.get(buildId)
  if (existing) return existing
  const p = runBuild(buildId, { provider: getProvider(), sandbox: getSandbox() })
    .catch((e) => { console.error('[orchestrator]', buildId, e); return 'lease_lost' as RunOutcome })
    .then(async (outcome) => {
      s.running.delete(buildId)
      // a command may have arrived while the runner was winding down
      const pending = await q.one(`SELECT 1 AS x FROM build_commands c JOIN builds b ON b.id=c.build_id WHERE c.build_id=$1 AND c.consumed_at IS NULL AND b.status IN ('planning','building','assembling','verifying','repairing') LIMIT 1`, [buildId]).catch(() => null)
      if (pending && outcome !== 'lease_lost') return kickBuild(buildId)
      return outcome
    }, (e) => { s.running.delete(buildId); throw e })
  s.running.set(buildId, p)
  return p
}

/** Wait for the in-process runner of a build, if any. */
export const settled = (buildId: string) => state().running.get(buildId) ?? Promise.resolve('finished' as RunOutcome)

/** Takeover loop for the standalone orchestrator process. */
export async function resumeOrphans(): Promise<number> {
  const ids = await orphanedBuilds()
  for (const id of ids) void kickBuild(id)
  return ids.length
}
