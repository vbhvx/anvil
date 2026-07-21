import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { env } from './env'

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex')
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url')

/** Tokens are stored only as peppered hashes. */
export const hashToken = (raw: string) => sha256(`${env().SESSION_PEPPER}:${raw}`)

const key = () => createHash('sha256').update(env().ENCRYPTION_KEY).digest()

/** AES-256-GCM: "k1.<iv>.<tag>.<ciphertext>" (used for TOTP secrets at rest). */
export function encrypt(plain: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key(), iv)
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return ['k1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.')
}

export function decrypt(payload: string): string {
  const [kid, iv, tag, ct] = payload.split('.')
  if (kid !== 'k1' || !iv || !tag || !ct) throw new Error('unsupported ciphertext')
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'))
  d.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8')
}
