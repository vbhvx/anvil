import { createHmac, randomBytes, randomInt } from 'node:crypto'
import { q } from '@/lib/db'
import { decrypt, encrypt, hashToken, sha256 } from '@/lib/crypto'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import { sendMail } from './mail'

// ---- TOTP (RFC 6238, HMAC-SHA1, 6 digits, 30 s) -------------------------------------------------------------

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function base32(buf: Buffer): string {
  let bits = 0, value = 0, out = ''
  for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5 } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}
export function base32Decode(s: string): Buffer {
  let bits = 0, value = 0
  const out: number[] = []
  for (const c of s.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(c)
    if (i < 0) throw new Error('bad base32')
    value = (value << 5) | i; bits += 5
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8 }
  }
  return Buffer.from(out)
}

export function totpAt(secretB32: string, timeMs: number, digits = 6, step = 30): string {
  const counter = Math.floor(timeMs / 1000 / step)
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(counter))
  const h = createHmac('sha1', base32Decode(secretB32)).update(buf).digest()
  const off = h[h.length - 1]! & 15
  const code = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!
  return String(code % 10 ** digits).padStart(digits, '0')
}

/** Accepts the current code and one step either side (clock drift). Returns the matched time-step counter or null. */
export function verifyTotp(secretB32: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null
  for (const drift of [0, -1, 1]) {
    const t = now + drift * 30_000
    if (totpAt(secretB32, t) === code) return Math.floor(t / 30_000)
  }
  return null
}

export const newTotpSecret = () => base32(randomBytes(20))
export const otpauthUri = (secret: string, email: string) => `otpauth://totp/Anvil:${encodeURIComponent(email)}?secret=${secret}&issuer=Anvil&algorithm=SHA1&digits=6&period=30`

// ---- recovery codes ---------------------------------------------------------------------------------------

export const RECOVERY_COUNT = 8
function newRecoveryCode() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
  const part = () => Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('')
  return `${part()}-${part()}`
}
export const normalizeRecovery = (c: string) => c.trim().toLowerCase()

export async function regenerateRecoveryCodes(userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_COUNT }, newRecoveryCode)
  await q.exec('DELETE FROM recovery_codes WHERE user_id=$1', [userId])
  for (const c of codes) await q.exec('INSERT INTO recovery_codes (id, user_id, code_hash) VALUES ($1,$2,$3)', [newId('rcv'), userId, hashToken(`rcv:${c}`)])
  return codes
}

export async function recoveryCodesLeft(userId: string) {
  return (await q.one('SELECT count(*)::int AS n FROM recovery_codes WHERE user_id=$1 AND used_at IS NULL', [userId])).n as number
}

async function consumeRecoveryCode(userId: string, code: string): Promise<boolean> {
  const row = await q.one('UPDATE recovery_codes SET used_at=now() WHERE user_id=$1 AND code_hash=$2 AND used_at IS NULL RETURNING id', [userId, hashToken(`rcv:${normalizeRecovery(code)}`)])
  return Boolean(row)
}

// ---- setup / enable / disable -----------------------------------------------------------------------------

/** Step 1: create a pending secret (not active until a valid code proves the authenticator works). */
export async function beginTotpSetup(userId: string, email: string) {
  const secret = newTotpSecret()
  await q.exec('UPDATE users SET totp_secret_enc=$2, totp_enabled=false WHERE id=$1', [userId, encrypt(secret)])
  return { secret, uri: otpauthUri(secret, email) }
}

export async function enableTotp(userId: string, code: string): Promise<string[]> {
  const u = await q.one('SELECT totp_secret_enc, totp_enabled FROM users WHERE id=$1', [userId])
  if (!u?.totp_secret_enc) throw new DomainError('INVALID_STATE', 'Start two-factor setup first.')
  if (u.totp_enabled) throw new DomainError('CONFLICT', 'Two-factor authentication is already on.')
  if (verifyTotp(decrypt(u.totp_secret_enc), code.trim()) === null) throw new DomainError('VALIDATION', 'That code is not right. Check your authenticator and try again.', { field: 'code' })
  await q.exec('UPDATE users SET totp_enabled=true WHERE id=$1', [userId])
  return regenerateRecoveryCodes(userId)
}

export async function disableTotp(userId: string) {
  await q.exec('UPDATE users SET totp_enabled=false, totp_secret_enc=NULL WHERE id=$1', [userId])
  await q.exec('DELETE FROM recovery_codes WHERE user_id=$1', [userId])
}

// ---- emailed codes ----------------------------------------------------------------------------------------

const OTP_MINUTES = 10
export async function sendEmailOtp(user: { id: string; email: string }) {
  const recent = await q.one(`SELECT count(*)::int AS n FROM tokens WHERE user_id=$1 AND kind='otp_email' AND created_at > now() - interval '10 minutes'`, [user.id])
  if (recent.n >= 5) throw new DomainError('RATE_LIMITED', 'Too many codes requested. Wait a few minutes.')
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  await q.exec(`UPDATE tokens SET used_at=now() WHERE user_id=$1 AND kind='otp_email' AND used_at IS NULL`, [user.id])
  await q.exec(`INSERT INTO tokens (id, user_id, kind, token_hash, expires_at) VALUES ($1,$2,'otp_email',$3, now() + ($4 || ' minutes')::interval)`, [newId('tok'), user.id, hashToken(`otp:${user.id}:${code}`), String(OTP_MINUTES)])
  await sendMail({ to: user.email, subject: 'Your Anvil sign-in code', text: `Your sign-in code is ${code}. It expires in ${OTP_MINUTES} minutes. If you did not try to sign in, change your password.` })
}

async function checkEmailOtp(userId: string, code: string): Promise<boolean> {
  const row = await q.one(`SELECT id, token_hash, attempts FROM tokens WHERE user_id=$1 AND kind='otp_email' AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1`, [userId])
  if (!row) return false
  if (row.attempts >= 5) throw new DomainError('RATE_LIMITED', 'Too many wrong codes. Request a new one.')
  if (row.token_hash === hashToken(`otp:${userId}:${code}`)) {
    await q.exec('UPDATE tokens SET used_at=now() WHERE id=$1', [row.id])
    return true
  }
  await q.exec('UPDATE tokens SET attempts=attempts+1 WHERE id=$1', [row.id])
  return false
}

/** One entry point for the sign-in prompt: authenticator code, emailed 6-digit code, or recovery code. */
export async function verifySecondFactor(userId: string, input: string): Promise<'totp' | 'email' | 'recovery'> {
  const code = input.trim()
  if (/^\d{6}$/.test(code)) {
    const u = await q.one('SELECT totp_secret_enc, totp_enabled FROM users WHERE id=$1', [userId])
    if (u?.totp_enabled && u.totp_secret_enc) {
      const step = verifyTotp(decrypt(u.totp_secret_enc), code)
      if (step !== null) {
        // A TOTP code is single-use: remember the step so a shoulder-surfed code cannot be replayed within its window.
        const key = sha256(`totp:${userId}:${step}`)
        const fresh = await q.one(`INSERT INTO tokens (id, user_id, kind, token_hash, expires_at, used_at) VALUES ($1,$2,'otp_email',$3, now() + interval '2 minutes', now()) ON CONFLICT (token_hash) DO NOTHING RETURNING id`, [newId('tok'), userId, key])
        if (fresh) return 'totp'
      }
    }
    if (await checkEmailOtp(userId, code)) return 'email'
  } else if (/^[a-z0-9]{5}-[a-z0-9]{5}$/i.test(code)) {
    if (await consumeRecoveryCode(userId, code)) return 'recovery'
  }
  throw new DomainError('VALIDATION', 'That code did not work. Use an authenticator code, an emailed code, or a recovery code.', { field: 'code' })
}

/** A secret that was generated but not yet confirmed with a code (setup in progress). */
export async function pendingTotp(userId: string, email: string) {
  const u = await q.one('SELECT totp_secret_enc, totp_enabled FROM users WHERE id=$1', [userId])
  if (!u?.totp_secret_enc || u.totp_enabled) return null
  const secret = decrypt(u.totp_secret_enc)
  return { secret, uri: otpauthUri(secret, email) }
}
