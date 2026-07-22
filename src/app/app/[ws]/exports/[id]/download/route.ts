import { NextRequest } from 'next/server'
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/server/session'
import { getSessionUser } from '@/modules/identity'
import { resolveTenant } from '@/modules/workspaces'
import { downloadExport } from '@/modules/exports'
import { isDomainError } from '@/lib/errors'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest, ctx: { params: Promise<{ ws: string; id: string }> }) {
  const { ws, id } = await ctx.params
  const auth = await getSessionUser((await cookies()).get(SESSION_COOKIE())?.value)
  if (!auth || auth.session.mfaPending) return new Response('Unauthorized', { status: 401 })
  const tenant = await resolveTenant(auth.user.id, ws)
  if (!tenant) return new Response('Not found', { status: 404 })
  try {
    const f = await downloadExport(tenant, id)
    return new Response(new Uint8Array(f.bytes), { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${f.name}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
  } catch (e) {
    if (isDomainError(e)) return new Response(e.message, { status: e.status })
    throw e
  }
}
