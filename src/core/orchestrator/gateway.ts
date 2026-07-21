import { z } from 'zod'
import { fenced } from './events'
import { newId } from '@/lib/ids'
import { DomainError } from '@/lib/errors'
import { PROMPT_VERSIONS, ProviderError, SCHEMAS, type AgentRequest, type AgentRole, type ContextPack, type LlmProvider } from '../agents/protocol'
import { promptHashOf } from '../agents/mock'

export class BudgetExceededError extends DomainError {
  constructor(readonly what: 'tokens' | 'cost' | 'wall_clock') { super('LIMIT_EXCEEDED', `Build budget exceeded (${what}).`, { code: 'budget_exceeded', budget: what }) }
}

export interface Budgets { max_tokens: number; max_cost_micros: number; max_wall_minutes: number; max_repair_cycles: number; max_review_rounds: number; parallelism: number }
export const DEFAULT_BUDGETS: Budgets = { max_tokens: 1_200_000, max_cost_micros: 5_000_000, max_wall_minutes: 45, max_repair_cycles: 3, max_review_rounds: 3, parallelism: 3 }

/** Mock price card, microdollars per token. */
const PRICE: Record<string, [number, number]> = { 'mock-strong-1': [3, 15], 'mock-code-1': [3, 15], 'mock-reviewer-1': [2, 10], 'mock-small-1': [1, 4] }
export const costMicros = (model: string, tin: number, tout: number) => { const [a, b] = PRICE[model] ?? [3, 15]; return tin * a + tout * b }

export interface CallScope { buildId: string; epoch: number; taskId?: string | null; agentRef: string }
export interface GatewayOptions { sleep?: (ms: number) => Promise<void>; maxProviderRetries?: number }

const estimate = (req: AgentRequest) => Math.ceil((JSON.stringify(req.input).length + JSON.stringify(req.context.requirements).length + Object.values(req.context.files).join('').length) / 4) + 400

/**
 * Every model call goes through here: reserve budget under the build row lock, call the provider with backoff on
 * retryable errors, validate the structured reply against the role's schema (two repair attempts), then record the call.
 */
export class AgentGateway {
  constructor(private provider: LlmProvider, private opts: GatewayOptions = {}) {}

  get providerId() { return this.provider.id }

  async call<R extends AgentRole>(scope: CallScope, role: R, input: Record<string, unknown>, context: ContextPack): Promise<z.infer<(typeof SCHEMAS)[R]>> {
    const version = PROMPT_VERSIONS[role]
    const base: AgentRequest = { role, promptVersion: version, promptHash: promptHashOf(role, version), input, context }
    let repair: AgentRequest['repair']
    for (let attempt = 0; attempt < 3; attempt++) {
      const req = { ...base, repair }
      const est = estimate(req)
      await this.reserve(scope, est)
      let res
      try { res = await this.withBackoff(() => this.provider.complete(req)) } catch (e) { await this.settle(scope, req, est, 0, 0, 0, 'error:' + String((e as Error)?.message ?? e).slice(0, 60), 'unknown'); throw e }
      const cost = costMicros(res.model, res.tokensIn, res.tokensOut)
      const parsed = SCHEMAS[role].safeParse(res.output)
      await this.settle(scope, req, est, res.tokensIn, res.tokensOut, cost, parsed.success ? 'ok' : 'invalid_output', res.model)
      if (parsed.success) return parsed.data as z.infer<(typeof SCHEMAS)[R]>
      repair = { attempt: attempt + 1, error: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }
    }
    throw new DomainError('VALIDATION', `The ${role} agent returned malformed output three times (${repair?.error}).`, { code: 'protocol_error', category: 'model' })
  }

  private async withBackoff<T>(fn: () => Promise<T>): Promise<T> {
    const max = this.opts.maxProviderRetries ?? 3
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
    for (let i = 0; ; i++) {
      try { return await fn() } catch (e) {
        if (!(e instanceof ProviderError) || !e.retryable || i >= max) throw e
        await sleep(Math.min(2000, 100 * 2 ** i) + Math.floor(Math.random() * 50))
      }
    }
  }

  /** Reserve the estimate against the build's budgets before the call, holding the build row lock. */
  private async reserve(scope: CallScope, est: number) {
    await fenced(scope.buildId, scope.epoch, async (tx) => {
      const b = await tx.one('SELECT budgets, spent_tokens, spent_cost_micros, created_at FROM builds WHERE id=$1', [scope.buildId])
      const budgets: Budgets = { ...DEFAULT_BUDGETS, ...b.budgets }
      if (Number(b.spent_tokens) + est > budgets.max_tokens) throw new BudgetExceededError('tokens')
      if (Number(b.spent_cost_micros) + est * 15 > budgets.max_cost_micros) throw new BudgetExceededError('cost')
      if (Date.now() - new Date(b.created_at).getTime() > budgets.max_wall_minutes * 60_000) throw new BudgetExceededError('wall_clock')
      await tx.query('UPDATE builds SET spent_tokens = spent_tokens + $2, spent_cost_micros = spent_cost_micros + $3 WHERE id=$1', [scope.buildId, est, est * 15])
    })
  }

  private async settle(scope: CallScope, req: AgentRequest, est: number, tin: number, tout: number, cost: number, outcome: string, model: string) {
    await fenced(scope.buildId, scope.epoch, async (tx) => {
      await tx.query('UPDATE builds SET spent_tokens = spent_tokens - $2 + $3, spent_cost_micros = spent_cost_micros - $4 + $5 WHERE id=$1', [scope.buildId, est, tin + tout, est * 15, cost])
      await tx.query('INSERT INTO llm_calls (id, build_id, task_id, agent_ref, provider, model, prompt_hash, tokens_in, tokens_out, cost_micros, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [newId('llm'), scope.buildId, scope.taskId ?? null, scope.agentRef, this.provider.id, model, req.promptHash, tin, tout, cost, outcome])
    })
  }
}
