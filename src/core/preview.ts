import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { env } from '@/lib/env'
import { q } from '@/lib/db'
import { type RunningProcess, type SandboxRun } from './sandbox/local'

/**
 * Preview ingress. Each preview is served on its own host name (`prv_x.localhost:<port>`), so it is a different origin
 * from the Anvil app and shares no cookies with it. Access needs a signed, expiring token (from a share link or
 * the cookie it sets). Generated apps never see Anvil cookies or Authorization headers: they are stripped.
 */

export interface LivePreview { id: string; run: SandboxRun; proc: RunningProcess; timer: NodeJS.Timeout }
interface PreviewState { live: Map<string, LivePreview>; ingress?: Promise<Server> }
type G = typeof globalThis & { __anvilPreview?: PreviewState }
const g = globalThis as G
const state = (): PreviewState => (g.__anvilPreview ??= { live: new Map() })

export const PREVIEW_TTL_MS = () => Number(process.env.PREVIEW_TTL_MS ?? 2 * 3600_000)
export const SHARE_TTL_MS = 24 * 3600_000

const secret = () => `preview:${env().SESSION_PEPPER}`
const sign = (body: string) => createHmac('sha256', secret()).update(body).digest('base64url')

/** `<previewId>.<expiryMs>.<signature>` */
export const mintToken = (previewId: string, ttlMs = SHARE_TTL_MS, now = Date.now()) => { const b = `${previewId}.${now + ttlMs}`; return `${b}.${sign(b)}` }

export function verifyToken(token: string | null | undefined, previewId: string, now = Date.now()): boolean {
  if (!token) return false
  const [id, exp, sig] = token.split('.')
  if (!id || !exp || !sig || id !== previewId) return false
  const want = Buffer.from(sign(`${id}.${exp}`)), got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return false
  return Number(exp) > now
}

export function registerLive(p: LivePreview) { state().live.set(p.id, p) }

export async function stopPreview(id: string, status: 'stopped' | 'expired' = 'stopped') {
  const l = state().live.get(id)
  state().live.delete(id)
  if (l) { clearTimeout(l.timer); await l.proc.stop().catch(() => {}); await l.run.destroy().catch(() => {}) }
  await q.exec(`UPDATE previews SET status=$2 WHERE id=$1 AND status IN ('starting','running')`, [id, status])
}

/** Previews recorded as running whose process is gone (restart, crash) are marked stopped; past-expiry ones are stopped. */
export async function reconcilePreviews() {
  const rows = await q.rows(`SELECT id, expires_at FROM previews WHERE status IN ('starting','running')`)
  for (const r of rows) {
    const l = state().live.get(r.id)
    if (new Date(r.expires_at) < new Date()) await stopPreview(r.id, 'expired')
    else if (!l || l.proc.exited()) await stopPreview(r.id, 'stopped')
  }
  await q.exec(`UPDATE previews SET status='expired' WHERE status IN ('stopped') AND expires_at < now()`)
}

const BANNER = '<div style="position:fixed;bottom:0;left:0;right:0;z-index:2147483647;background:#1b1d22;color:#f7f6f2;font:13px system-ui;padding:6px 12px">Machine-generated preview from Anvil. Unreviewed code: do not enter real credentials.</div>'

export function ingressOrigin(port: number, previewId: string) { return `http://${previewId}.localhost:${port}` }

export async function ensureIngress(): Promise<Server> {
  const s = state()
  s.ingress ??= new Promise<Server>((resolve, reject) => {
    const appOrigin = new URL(env().APP_URL).origin
    const server = createServer(async (req, res) => {
      const host = (req.headers.host ?? '').split(':')[0]!
      const id = host.endsWith('.localhost') ? host.slice(0, -'.localhost'.length) : ''
      const url = new URL(req.url ?? '/', 'http://x')
      const cookieTok = /(?:^|;\s*)anvil_prv=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
      const qTok = url.searchParams.get('t')
      const deny = (code: number, msg: string) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(msg) }
      if (!/^prv_[0-9a-z]+$/.test(id)) return deny(404, 'No such preview.')
      if (!verifyToken(qTok, id) && !verifyToken(cookieTok, id)) return deny(401, 'This preview link is missing, invalid or has expired.')
      const live = s.live.get(id)
      if (!live || live.proc.exited()) return deny(410, 'This preview is not running any more.')
      if (qTok && verifyToken(qTok, id)) {
        url.searchParams.delete('t')
        res.writeHead(302, { location: url.pathname + (url.search || ''), 'set-cookie': `anvil_prv=${qTok}; HttpOnly; Path=/; SameSite=Lax`, 'cache-control': 'no-store' })
        return res.end()
      }
      const headers = { ...req.headers, host: `127.0.0.1:${live.proc.port}` } as Record<string, string | string[] | undefined>
      delete headers.cookie // Anvil cookies never reach generated code; its own bearer tokens still pass
      const up = httpRequest({ host: '127.0.0.1', port: live.proc.port, path: url.pathname + url.search, method: req.method, headers }, (ur) => {
        const out: Record<string, string | string[] | undefined> = { ...ur.headers, 'x-anvil-machine-generated': 'true', 'content-security-policy': `default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors ${appOrigin}; base-uri 'none'`, 'referrer-policy': 'no-referrer' }
        const html = String(ur.headers['content-type'] ?? '').includes('text/html')
        if (!html) { res.writeHead(ur.statusCode ?? 502, out); ur.pipe(res); return }
        const chunks: Buffer[] = []
        ur.on('data', (c: Buffer) => chunks.push(c))
        ur.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8').replace(/<\/body>/i, BANNER + '</body>')
          delete out['content-length']
          res.writeHead(ur.statusCode ?? 502, out)
          res.end(body)
        })
      })
      up.on('error', () => deny(502, 'The preview did not answer.'))
      req.pipe(up)
    })
    server.once('error', reject)
    server.listen(Number(process.env.PREVIEW_PORT ?? 0), '127.0.0.1', () => resolve(server))
  })
  return s.ingress
}

export async function ingressPort(): Promise<number> { return ((await ensureIngress()).address() as AddressInfo).port }

export async function closeIngress() {
  const s = state()
  for (const id of [...s.live.keys()]) await stopPreview(id)
  if (s.ingress) { const srv = await s.ingress; await new Promise<void>((r) => { srv.close(() => r()); srv.closeAllConnections() }); s.ingress = undefined }
}
