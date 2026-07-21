import { NextRequest } from 'next/server'
import { cookies } from 'next/headers'
import { q } from '@/lib/db'
import { SESSION_COOKIE } from '@/lib/server/session'
import { getSessionUser } from '@/modules/identity'
import { resolveTenant } from '@/modules/workspaces'
import { enforceRateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

/**
 * Server-sent events for one build. Events carry the build_events sequence number as their id, so a reconnecting
 * client resumes from Last-Event-ID. Access is the same as the page: a member of the workspace that owns the project.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const ws = req.nextUrl.searchParams.get('ws') ?? ''
  const auth = await getSessionUser((await cookies()).get(SESSION_COOKIE())?.value)
  if (!auth || auth.session.mfaPending) return new Response('Unauthorized', { status: 401 })
  try { enforceRateLimit('sse', auth.user.id, 30, 60) } catch { return new Response('Too many streams', { status: 429 }) }
  const tenant = await resolveTenant(auth.user.id, ws)
  const owns = tenant && (await q.one('SELECT 1 AS x FROM builds b JOIN projects p ON p.id=b.project_id WHERE b.id=$1 AND p.workspace_id=$2', [id, tenant.workspace.id]))
  if (!owns) return new Response('Not found', { status: 404 })
  let after = Number(req.headers.get('last-event-id') ?? 0) || 0
  const enc = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false
      const close = () => { if (!closed) { closed = true; try { controller.close() } catch { /* already closed */ } } }
      req.signal.addEventListener('abort', close)
      controller.enqueue(enc.encode('retry: 3000\n\n'))
      const started = Date.now()
      while (!closed && Date.now() - started < 10 * 60_000) {
        const rows = await q.rows('SELECT seq, type FROM build_events WHERE build_id=$1 AND seq>$2 ORDER BY seq LIMIT 50', [id, after])
        if (rows.length) { after = rows.at(-1)!.seq; controller.enqueue(enc.encode(`id: ${after}\nevent: change\ndata: ${JSON.stringify({ types: rows.map((r) => r.type) })}\n\n`)) }
        const b = await q.one('SELECT status FROM builds WHERE id=$1', [id])
        if (!b || !['planning', 'building', 'assembling', 'verifying', 'repairing'].includes(b.status)) { controller.enqueue(enc.encode(`event: end\ndata: ${JSON.stringify({ status: b?.status })}\n\n`)); break }
        await new Promise((r) => setTimeout(r, 1000))
      }
      close()
    },
  })
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', connection: 'keep-alive' } })
}
