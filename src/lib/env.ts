import { z } from 'zod'

const optional = z.string().optional().transform((v) => (v && v.length > 0 ? v : undefined))

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_URL: z.string().url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1),
  SESSION_PEPPER: z.string().min(32, 'SESSION_PEPPER must be at least 32 characters'),
  ENCRYPTION_KEY: z.string().min(32, 'ENCRYPTION_KEY must be at least 32 characters'),
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  GITHUB_CLIENT_ID: optional,
  GITHUB_CLIENT_SECRET: optional,
})

export type Env = z.infer<typeof schema>
let cached: Env | undefined

/** Validated at first use so a bad deploy fails loudly with the missing key names. */
export function env(): Env {
  if (cached) return cached
  const parsed = schema.safeParse(process.env)
  if (!parsed.success) {
    const keys = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    throw new Error(`Invalid environment: ${keys}`)
  }
  cached = parsed.data
  return cached
}

/** Cookies are `Secure` (and `__Host-` prefixed) when the app is served over https, so plain-http local runs still work in every browser. */
export const secureCookies = () => env().APP_URL.startsWith('https://')
