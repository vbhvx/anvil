import { z } from 'zod'

/** The typed action protocol between the orchestrator and any model provider. Every agent reply is parsed against these schemas. */

export type AgentRole = 'intake' | 'planner' | 'architect' | 'implementer' | 'reviewer' | 'repair' | 'merger' | 'summariser'

export const smokeStep = z.object({
  method: z.enum(['GET', 'POST', 'PUT', 'DELETE']), path: z.string().max(200), body: z.unknown().optional(), auth: z.boolean().optional(),
  expectStatus: z.number().int(), expectJson: z.record(z.string(), z.unknown()).optional(), expectText: z.string().optional(), save: z.record(z.string(), z.string()).optional(),
})
export const criterion = z.object({ text: z.string().min(3).max(500), smoke: z.object({ id: z.string(), steps: z.array(smokeStep).min(1).max(12) }).optional() })

export const requirementDraft = z.object({
  ref: z.string().regex(/^R-\d{1,3}$/), kind: z.enum(['story', 'constraint', 'nfr', 'non_goal']), statement: z.string().min(5).max(600),
  acceptance: z.array(criterion).max(10), priority: z.number().int().min(1).max(3),
})
export const questionDraft = z.object({ key: z.string().regex(/^[a-z_]{2,30}$/), prompt: z.string().min(5).max(300), options: z.array(z.string()).max(8) })

export const intakeOutput = z.object({ requirements: z.array(requirementDraft).max(60).optional(), questions: z.array(questionDraft).max(8).optional(), warnings: z.array(z.string()).optional() })

export const decisionDraft = z.object({ key: z.string().regex(/^[a-z_]{2,30}$/), value: z.string().min(1).max(200), rationale: z.string().max(400) })
export const architectOutput = z.object({ decisions: z.array(decisionDraft).min(1).max(20) })

export const taskDraft = z.object({
  key: z.string().regex(/^[a-z0-9:_-]{2,40}$/), title: z.string().min(3).max(120),
  kind: z.enum(['architecture', 'backend', 'frontend', 'data', 'tests', 'config', 'merge', 'repair']),
  ownerAgent: z.string(), dependsOn: z.array(z.string()), acceptance: z.array(z.string()).min(1).max(8), requirementRefs: z.array(z.string()),
  decisionKeys: z.array(z.string()), allowedPaths: z.array(z.string()).min(1).max(20), params: z.record(z.string(), z.unknown()), estimateTokens: z.number().int().min(100).max(60000),
})
export const plannerOutput = z.object({ tasks: z.array(taskDraft).min(1).max(60) })

export const fileWrite = z.object({ path: z.string().min(1).max(300), op: z.enum(['add', 'modify', 'delete']), content: z.string().max(400_000).optional() })
export const implementerOutput = z.object({ action: z.literal('apply_changes'), summary: z.string().min(3).max(400), files: z.array(fileWrite).max(120), dependenciesAdded: z.array(z.string()).max(20).default([]) })

export const finding = z.object({ severity: z.enum(['info', 'low', 'medium', 'high']), path: z.string().nullable(), line: z.number().int().nullable(), message: z.string().min(3).max(400), requirementRef: z.string().nullable() })
export const reviewerOutput = z.object({ verdict: z.enum(['approve', 'request_changes', 'reject']), findings: z.array(finding).max(50) })

export const repairOutput = z.object({ diagnosis: z.string().max(400), category: z.enum(['model', 'tooling', 'infrastructure', 'user', 'policy']), files: z.array(fileWrite).max(40) })
export const mergerOutput = z.object({ files: z.array(fileWrite).max(40), notes: z.string().max(300).default('') })

export const SCHEMAS = { intake: intakeOutput, architect: architectOutput, planner: plannerOutput, implementer: implementerOutput, reviewer: reviewerOutput, repair: repairOutput, merger: mergerOutput, summariser: z.object({ summary: z.string() }) } as const

export type Finding = z.infer<typeof finding>

export interface ContextPack {
  project: { name: string; stackProfile: string; spec: string; answers: Record<string, string> }
  /** Architecture decisions are immutable constraints for every implementer. */
  decisions: Record<string, string>
  requirements: { ref: string; kind: string; statement: string; acceptance: unknown }[]
  conventions: string
  files: Record<string, string>
  repoMap: string[]
  dependencyDiffs: { taskKey: string; summary: string; paths: string[] }[]
  elided: string[]
}

export interface AgentRequest {
  role: AgentRole
  promptVersion: string
  promptHash: string
  input: Record<string, unknown>
  context: ContextPack
  /** Set on a retry after the previous reply failed schema validation. */
  repair?: { attempt: number; error: string }
}

export interface AgentResponse { output: unknown; tokensIn: number; tokensOut: number; model: string }

export interface LlmProvider {
  readonly id: string
  complete(req: AgentRequest): Promise<AgentResponse>
}

export class ProviderError extends Error {
  constructor(message: string, readonly status: number, readonly retryable: boolean) { super(message) }
}

export const PROMPT_VERSIONS: Record<AgentRole, string> = {
  intake: 'intake@1', planner: 'planner@1', architect: 'architect@1', implementer: 'implementer@1', reviewer: 'reviewer@1', repair: 'repair@1', merger: 'merger@1', summariser: 'summariser@1',
}
