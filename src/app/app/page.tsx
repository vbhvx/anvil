import { redirect } from 'next/navigation'
import { homeFor, requireAuth } from '@/lib/server/session'

export const dynamic = 'force-dynamic'
export default async function AppIndex() {
  const { user } = await requireAuth()
  redirect(await homeFor(user))
}
