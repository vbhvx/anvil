import { q, withTx } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'

export async function listThreads(userId: string, workspaceId: string) {
  return q.rows(
    `SELECT t.id, t.subject, t.status, t.created_at, t.updated_at, (SELECT count(*)::int FROM inbox_messages m WHERE m.thread_id=t.id) AS messages
       FROM inbox_threads t WHERE t.user_id=$1 AND t.workspace_id=$2 ORDER BY t.updated_at DESC`,
    [userId, workspaceId],
  )
}

export async function getThread(userId: string, workspaceId: string, id: string) {
  const t = await q.one('SELECT id, subject, status, created_at FROM inbox_threads WHERE id=$1 AND user_id=$2 AND workspace_id=$3', [id, userId, workspaceId])
  if (!t) throw new DomainError('NOT_FOUND', 'Conversation not found.')
  const messages = await q.rows('SELECT id, author, body, created_at FROM inbox_messages WHERE thread_id=$1 ORDER BY created_at, id', [id])
  return { ...t, messages }
}

const clean = (v: string, max: number, field: string, label: string) => {
  const s = v.trim()
  if (!s) throw new DomainError('VALIDATION', `Enter ${label}.`, { field })
  if (s.length > max) throw new DomainError('VALIDATION', `${label[0]!.toUpperCase()}${label.slice(1)} is too long (${max} characters max).`, { field })
  return s
}

/** Support is simulated: a thread gets an automatic acknowledgement and no human replies. */
export async function createThread(userId: string, workspaceId: string, subject: string, body: string) {
  const s = clean(subject, 120, 'subject', 'a subject'), b = clean(body, 5000, 'body', 'a message')
  const id = newId('thr')
  await withTx(async (tx) => {
    await tx.query('INSERT INTO inbox_threads (id, workspace_id, user_id, subject) VALUES ($1,$2,$3,$4)', [id, workspaceId, userId, s])
    await tx.query(`INSERT INTO inbox_messages (id, thread_id, author, body) VALUES ($1,$2,'user',$3)`, [newId('msg'), id, b])
    await tx.query(`INSERT INTO inbox_messages (id, thread_id, author, body, created_at) VALUES ($1,$2,'support',$3, now() + interval '1 millisecond')`, [newId('msg'), id, 'Thanks, we have your message. This is a simulated support desk, so no one will reply, but the thread is saved here and you can add to it.'])
  })
  return id
}

export async function replyThread(userId: string, workspaceId: string, id: string, body: string) {
  const b = clean(body, 5000, 'body', 'a reply')
  const t = await q.one('SELECT status FROM inbox_threads WHERE id=$1 AND user_id=$2 AND workspace_id=$3', [id, userId, workspaceId])
  if (!t) throw new DomainError('NOT_FOUND', 'Conversation not found.')
  if (t.status === 'closed') throw new DomainError('INVALID_STATE', 'This conversation is closed. Reopen it to reply.')
  await q.exec(`INSERT INTO inbox_messages (id, thread_id, author, body) VALUES ($1,$2,'user',$3)`, [newId('msg'), id, b])
  await q.exec('UPDATE inbox_threads SET updated_at=now() WHERE id=$1', [id])
}

export async function setThreadStatus(userId: string, workspaceId: string, id: string, status: 'open' | 'closed') {
  const r = await q.one('UPDATE inbox_threads SET status=$4, updated_at=now() WHERE id=$1 AND user_id=$2 AND workspace_id=$3 RETURNING id', [id, userId, workspaceId, status])
  if (!r) throw new DomainError('NOT_FOUND', 'Conversation not found.')
}
