import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { q, withTx } from '@/lib/db'
import { env } from '@/lib/env'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import { appUrl } from './mail'

/**
 * Google and GitHub sign-in (authorization code with PKCE). A provider is "configured" only when both its client id and secret
 * are set; otherwise its button is not shown and the routes answer 404, and nothing here ever calls the network.
 */
export type Provider = 'google' | 'github'
export const isProvider = (v: string): v is Provider => v === 'google' || v === 'github'

const CFG = {
  google: { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'openid email profile' },
  github: { auth: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', scope: 'read:user user:email' },
}

export function configuredProviders(): Provider[] {
  const e = env()
  const out: Provider[] = []
  if (e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET) out.push('google')
  if (e.GITHUB_CLIENT_ID && e.GITHUB_CLIENT_SECRET) out.push('github')
  return out
}
const creds = (p: Provider) => (p === 'google' ? { id: env().GOOGLE_CLIENT_ID!, secret: env().GOOGLE_CLIENT_SECRET! } : { id: env().GITHUB_CLIENT_ID!, secret: env().GITHUB_CLIENT_SECRET! })
const redirectUri = (p: Provider) => appUrl(`/api/auth/oauth/${p}/callback`)

const sign = (data: string) => createHmac('sha256', env().SESSION_PEPPER).update(`oauth:${data}`).digest('base64url')
export function sealState(payload: { state: string; verifier: string; next: string }): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${sign(body)}`
}
export function openState(cookie: string | undefined): { state: string; verifier: string; next: string } | null {
  if (!cookie) return null
  const [body, mac] = cookie.split('.')
  if (!body || !mac) return null
  const want = sign(body)
  if (mac.length !== want.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null
  try { return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) } catch { return null }
}

export function startOAuth(provider: Provider, next: string) {
  if (!configuredProviders().includes(provider)) throw new DomainError('NOT_FOUND', 'That sign-in method is not configured.')
  const state = randomBytes(16).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const u = new URL(CFG[provider].auth)
  u.searchParams.set('client_id', creds(provider).id)
  u.searchParams.set('redirect_uri', redirectUri(provider))
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('scope', CFG[provider].scope)
  u.searchParams.set('state', state)
  u.searchParams.set('code_challenge', challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  return { url: u.toString(), cookie: sealState({ state, verifier, next }) }
}

export interface OAuthProfile { providerUserId: string; email: string; emailVerified: boolean; name: string }

export async function exchangeCode(provider: Provider, code: string, verifier: string): Promise<OAuthProfile> {
  const c = creds(provider)
  const tokenRes = await fetch(CFG[provider].token, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, code, redirect_uri: redirectUri(provider), grant_type: 'authorization_code', code_verifier: verifier }),
    signal: AbortSignal.timeout(10_000),
  })
  const tok: any = await tokenRes.json().catch(() => ({}))
  if (!tokenRes.ok || !tok.access_token) throw new DomainError('TOKEN_INVALID', 'The provider did not accept the sign-in. Try again.')
  const auth = { authorization: `Bearer ${tok.access_token}`, accept: 'application/json', 'user-agent': 'anvil' }
  if (provider === 'google') {
    const p: any = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: auth, signal: AbortSignal.timeout(10_000) })).json()
    return { providerUserId: String(p.sub), email: String(p.email ?? '').toLowerCase(), emailVerified: p.email_verified === true, name: String(p.name ?? p.email ?? 'Google user') }
  }
  const p: any = await (await fetch('https://api.github.com/user', { headers: auth, signal: AbortSignal.timeout(10_000) })).json()
  const emails: any[] = await (await fetch('https://api.github.com/user/emails', { headers: auth, signal: AbortSignal.timeout(10_000) })).json().catch(() => [])
  const primary = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified) : undefined
  return { providerUserId: String(p.id), email: String(primary?.email ?? '').toLowerCase(), emailVerified: Boolean(primary), name: String(p.name ?? p.login ?? 'GitHub user') }
}

/** Find the linked account, else link by verified email, else create a verified user. Unverified provider emails are never trusted. */
export async function findOrCreateOAuthUser(provider: Provider, profile: OAuthProfile): Promise<{ userId: string; created: boolean }> {
  const linked = await q.one('SELECT user_id FROM oauth_accounts WHERE provider=$1 AND provider_user_id=$2', [provider, profile.providerUserId])
  if (linked) return { userId: linked.user_id, created: false }
  if (!profile.email || !profile.emailVerified) throw new DomainError('VALIDATION', 'That account has no verified email address, so Anvil cannot sign you in with it.')
  return withTx(async (tx) => {
    const existing = await tx.one('SELECT id FROM users WHERE lower(email)=$1', [profile.email])
    let userId = existing?.id as string | undefined
    let created = false
    if (!userId) {
      userId = newId('usr')
      created = true
      await tx.query('INSERT INTO users (id, email, name, email_verified_at) VALUES ($1,$2,$3, now())', [userId, profile.email, profile.name.slice(0, 100)])
    } else {
      await tx.query('UPDATE users SET email_verified_at=COALESCE(email_verified_at, now()) WHERE id=$1', [userId])
    }
    await tx.query('INSERT INTO oauth_accounts (id, user_id, provider, provider_user_id, email) VALUES ($1,$2,$3,$4,$5)', [newId('oau'), userId, provider, profile.providerUserId, profile.email])
    return { userId, created }
  })
}

export const listLinkedAccounts = (userId: string) => q.rows('SELECT id, provider, email, created_at FROM oauth_accounts WHERE user_id=$1 ORDER BY created_at', [userId])
