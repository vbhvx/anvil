import { NextRequest } from 'next/server'
import { handleApi } from '@/lib/server/api-v1'

export const dynamic = 'force-dynamic'
type Ctx = { params: Promise<{ path?: string[] }> }
const h = async (req: NextRequest, ctx: Ctx) => handleApi(req, (await ctx.params).path ?? [])
export { h as GET, h as POST }
