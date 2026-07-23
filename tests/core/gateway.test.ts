import { beforeEach, describe, expect, it } from 'vitest'
import { q } from '@/lib/db'
import { newId } from '@/lib/ids'
import { AgentGateway, BudgetExceededError, DEFAULT_BUDGETS, costMicros } from '@/core/orchestrator/gateway'
import { acquireLease } from '@/core/orchestrator/lease'
import { MockProvider } from '@/core/agents/mock'
import { ProviderError, type AgentRequest, type ContextPack, type LlmProvider } from '@/core/agents/protocol'
import { makeApprovedProject, makeTenant, resetDb } from '../helpers/fixtures'

beforeEach(async () => { await resetDb() })

const ctx: ContextPack = { project: { name: 'x', stackProfile: 'next_ts', spec: 'Notes app. CRUD for notes. No login.', answers: {} }, decisions: {}, requirements: [], conventions: '', files: {}, repoMap: [], dependencyDiffs: [], elided: [] }

async function build(budgets: object = {}) {
  const f = await makeTenant('pro')
  const { project } = await makeApprovedProject(f)
  const set = await q.one('SELECT id FROM requirement_sets WHERE project_id=$1', [project.id])
  const id = newId('bld')
  await q.exec(`INSERT INTO builds (id, project_id, requirement_set_id, number, stack_profile, budgets) VALUES ($1,$2,$3,1,'next_ts',$4::jsonb)`, [id, project.id, set.id, JSON.stringify(budgets)])
  const lease = (await acquireLease(id, 'o'))!
  return { id, scope: { buildId: id, epoch: lease.epoch, agentRef: 'architect' } }
}

describe('agent gateway', () => {
  it('records every call with tokens, cost and a prompt hash, and charges the build', async () => {
    const { id, scope } = await build()
    const out = await new AgentGateway(new MockProvider()).call(scope, 'architect', {}, ctx)
    expect(out.decisions.length).toBeGreaterThan(3)
    const call = await q.one('SELECT * FROM llm_calls WHERE build_id=$1', [id])
    expect(call).toMatchObject({ agent_ref: 'architect', provider: 'mock', model: 'mock-strong-1', outcome: 'ok' })
    expect(call.tokens_in).toBeGreaterThan(0)
    expect(Number(call.cost_micros)).toBe(costMicros('mock-strong-1', call.tokens_in, call.tokens_out))
    const b = await q.one('SELECT spent_tokens, spent_cost_micros FROM builds WHERE id=$1', [id])
    expect(Number(b.spent_tokens)).toBe(call.tokens_in + call.tokens_out)
    expect(Number(b.spent_cost_micros)).toBe(Number(call.cost_micros))
  })

  it('malformed structured output is repaired: the model is asked again, up to two more times', async () => {
    const { id, scope } = await build()
    const out = await new AgentGateway(new MockProvider({ invalid_output_once: true })).call(scope, 'architect', {}, ctx)
    expect(out.decisions.length).toBeGreaterThan(0)
    expect((await q.rows('SELECT outcome FROM llm_calls WHERE build_id=$1 ORDER BY created_at', [id])).map((r) => r.outcome)).toEqual(['invalid_output', 'ok'])
    const always: LlmProvider = { id: 'bad', complete: async () => ({ output: { nope: true }, tokensIn: 10, tokensOut: 10, model: 'mock-strong-1' }) }
    await expect(new AgentGateway(always).call(scope, 'architect', {}, ctx)).rejects.toMatchObject({ extra: { code: 'protocol_error' } })
    expect((await q.one(`SELECT count(*)::int AS n FROM llm_calls WHERE build_id=$1 AND outcome='invalid_output'`, [id])).n).toBe(4)
  })

  it('retries a rate-limited provider with backoff and gives up on non-retryable errors', async () => {
    const { scope } = await build()
    const sleeps: number[] = []
    await new AgentGateway(new MockProvider({ rate_limit_once: true }), { sleep: async (ms) => { sleeps.push(ms) } }).call(scope, 'architect', {}, ctx)
    expect(sleeps.length).toBe(1)
    expect(sleeps[0]).toBeGreaterThanOrEqual(100)
    let calls = 0
    const down: LlmProvider = { id: 'down', complete: async () => { calls++; throw new ProviderError('boom', 500, false) } }
    await expect(new AgentGateway(down, { sleep: async () => {} }).call(scope, 'architect', {}, ctx)).rejects.toThrow('boom')
    expect(calls).toBe(1)
    let n = 0
    const flaky: LlmProvider = { id: 'flaky', complete: async (_r: AgentRequest) => { n++; throw new ProviderError('429', 429, true) } }
    await expect(new AgentGateway(flaky, { sleep: async () => {}, maxProviderRetries: 2 }).call(scope, 'architect', {}, ctx)).rejects.toThrow('429')
    expect(n).toBe(3)
  })

  it('reserves budget before the call and refuses once tokens, cost or wall clock would be exceeded', async () => {
    const tokens = await build({ ...DEFAULT_BUDGETS, max_tokens: 50 })
    await expect(new AgentGateway(new MockProvider()).call(tokens.scope, 'architect', {}, ctx)).rejects.toBeInstanceOf(BudgetExceededError)
    expect(Number((await q.one('SELECT spent_tokens FROM builds WHERE id=$1', [tokens.id])).spent_tokens)).toBe(0) // nothing charged for a refused call
    const cost = await build({ ...DEFAULT_BUDGETS, max_cost_micros: 100 })
    await expect(new AgentGateway(new MockProvider()).call(cost.scope, 'architect', {}, ctx)).rejects.toMatchObject({ what: 'cost' })
    const wall = await build({ ...DEFAULT_BUDGETS, max_wall_minutes: 1 })
    await q.exec(`UPDATE builds SET created_at = now() - interval '2 minutes' WHERE id=$1`, [wall.id])
    await expect(new AgentGateway(new MockProvider()).call(wall.scope, 'architect', {}, ctx)).rejects.toMatchObject({ what: 'wall_clock' })
  })

  it('a fenced-out orchestrator cannot spend the budget', async () => {
    const { id, scope } = await build()
    await acquireLease(id, 'someone-else', 60_000, true)
    await expect(new AgentGateway(new MockProvider()).call(scope, 'architect', {}, ctx)).rejects.toMatchObject({ code: 'LEASE_LOST' })
  })
})
