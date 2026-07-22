import { AppShell } from '@/components/app/shell'
import { requireTenant } from '@/lib/server/session'

export const dynamic = 'force-dynamic'

export default async function WsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ ws: string }> }) {
  const { ws } = await params
  const { user, tenant } = await requireTenant(ws)
  return <AppShell user={user} tenant={tenant}>{children}</AppShell>
}
