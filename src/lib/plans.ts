export type PlanKey = 'free' | 'pro' | 'team'

export interface Plan {
  key: PlanKey
  name: string
  priceCents: number
  buildsPerMonth: number
  tokensPerMonth: number
  sandboxMinutesPerMonth: number
  maxTasks: number
  parallelism: number
  retentionDays: number
  blurb: string
}

/** Plans differ by usage limits, not by features. Billing is simulated: no payment provider is called. */
export const PLANS: Record<PlanKey, Plan> = {
  free: { key: 'free', name: 'Free', priceCents: 0, buildsPerMonth: 5, tokensPerMonth: 400_000, sandboxMinutesPerMonth: 30, maxTasks: 24, parallelism: 2, retentionDays: 30, blurb: 'For trying Anvil on a real spec.' },
  pro: { key: 'pro', name: 'Pro', priceCents: 3900, buildsPerMonth: 40, tokensPerMonth: 4_000_000, sandboxMinutesPerMonth: 300, maxTasks: 60, parallelism: 3, retentionDays: 90, blurb: 'For one developer shipping prototypes every week.' },
  team: { key: 'team', name: 'Team', priceCents: 14900, buildsPerMonth: 200, tokensPerMonth: 20_000_000, sandboxMinutesPerMonth: 1500, maxTasks: 60, parallelism: 4, retentionDays: 365, blurb: 'For teams with reviewers and several projects.' },
}

export const isPlanKey = (v: unknown): v is PlanKey => v === 'free' || v === 'pro' || v === 'team'
export const planOf = (key: string): Plan => (isPlanKey(key) ? PLANS[key] : PLANS.free)
export const money = (cents: number) => (cents === 0 ? '$0' : `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`)
export const compact = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))
