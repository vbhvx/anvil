import { q } from '@/lib/db'
import { newId } from '@/lib/ids'

export interface NotificationInput { userId: string; workspaceId?: string | null; kind: string; title: string; body?: string; link?: string }

export async function notify(n: NotificationInput) {
  await q.exec('INSERT INTO notifications (id, user_id, workspace_id, kind, title, body, link) VALUES ($1,$2,$3,$4,$5,$6,$7)', [newId('ntf'), n.userId, n.workspaceId ?? null, n.kind, n.title, n.body ?? '', n.link ?? null])
}

export async function listNotifications(userId: string, limit = 100) {
  return q.rows('SELECT id, kind, title, body, link, read_at, created_at, workspace_id FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2', [userId, limit])
}
export const unreadCount = async (userId: string) => (await q.one('SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND read_at IS NULL', [userId])).n as number
export const markAllRead = (userId: string) => q.exec('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL', [userId])

export type NotifyPref = 'notify_review' | 'notify_build' | 'notify_verify'

/** Notify every workspace member who has not switched this kind of alert off. */
export async function notifyWorkspace(workspaceId: string, pref: NotifyPref, n: { kind: string; title: string; body?: string; link?: string }, opts: { roles?: string[] } = {}) {
  const users = await q.rows(
    `SELECT u.id FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND u.status='active' AND (u.preferences->>$2)::boolean IS NOT FALSE ${opts.roles ? 'AND m.role = ANY($3)' : ''}`,
    opts.roles ? [workspaceId, pref, opts.roles] : [workspaceId, pref],
  )
  for (const u of users) await notify({ userId: u.id, workspaceId, ...n })
  return users.length
}
