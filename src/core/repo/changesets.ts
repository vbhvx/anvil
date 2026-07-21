import { withTx, poolTx, type Tx } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'
import type { FileWrite } from '../agents/model'
import { diffStats, unifiedDiff, type UnifiedLine } from './diff'
import { mergeTrees, type MergeConflict, type Tree } from './merge'
import { blobHash, casRef, getBlob, getRef, putBlob, putCommit, putTree, snapshot, type Files } from './store'

export interface StoredChangeSet {
  id: string; buildId: string; taskId: string; baseCommit: string; resultCommit: string | null; status: string; summary: string
  filesChanged: number; additions: number; deletions: number; round: number; authorAgent: string; humanDecision: string | null; conflict: unknown
}
export interface ChangeFile { path: string; op: 'add' | 'modify' | 'delete'; oldContent: string | null; newContent: string | null }

const toCs = (r: any): StoredChangeSet => ({ id: r.id, buildId: r.build_id, taskId: r.task_id, baseCommit: r.base_commit, resultCommit: r.result_commit, status: r.status, summary: r.summary, filesChanged: r.files_changed, additions: r.additions, deletions: r.deletions, round: r.round, authorAgent: r.author_agent, humanDecision: r.human_decision, conflict: r.conflict })

/** Create the baseline commit (scaffold) and point `main` at it. */
export async function commitScaffold(repoId: string, files: FileWrite[], author: string, message: string, tx: Tx = poolTx): Promise<string> {
  const tree: Files = new Map()
  for (const f of files) tree.set(f.path, await putBlob(repoId, f.content ?? '', tx))
  const t = await putTree(repoId, tree, tx)
  const c = await putCommit(repoId, { tree: t, parents: [], message, author }, tx)
  if (!(await casRef(repoId, 'main', null, c.hash, tx))) throw new DomainError('CONFLICT', 'The repository already has a main branch.')
  return c.hash
}

export const applyFiles = (base: Tree, files: { path: string; op: string; content?: string | null }[]): Tree => {
  const out = new Map(base)
  for (const f of files) { if (f.op === 'delete') out.delete(f.path); else out.set(f.path, f.content ?? '') }
  return out
}

export async function storeChangeSet(tx: Tx, input: { repoId: string; buildId: string; taskId: string; baseCommit: string; files: FileWrite[]; summary: string; round: number; author: string; dependenciesAdded?: string[]; status?: string }): Promise<string> {
  const baseSnap = await snapshot(input.repoId, input.baseCommit, tx)
  const id = newId('chs')
  let adds = 0, dels = 0, changed = 0
  const rows: { path: string; op: string; oldBlob: string | null; newBlob: string | null }[] = []
  for (const f of input.files) {
    const old = baseSnap.get(f.path)
    const op = f.op === 'delete' ? 'delete' : old === undefined ? 'add' : 'modify'
    if (op === 'delete' && old === undefined) continue
    if (op === 'modify' && old === f.content) continue // no real change
    const st = diffStats(old ?? null, op === 'delete' ? null : f.content ?? '')
    adds += st.additions; dels += st.deletions; changed++
    rows.push({ path: f.path, op, oldBlob: old === undefined ? null : blobHash(input.repoId, old), newBlob: op === 'delete' ? null : await putBlob(input.repoId, f.content ?? '', tx) })
  }
  await tx.query('INSERT INTO change_sets (id, build_id, task_id, base_commit, status, summary, files_changed, additions, deletions, round, author_agent, dependencies_added) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [id, input.buildId, input.taskId, input.baseCommit, input.status ?? 'in_review', input.summary.slice(0, 400), changed, adds, dels, input.round, input.author, JSON.stringify(input.dependenciesAdded ?? [])])
  for (const r of rows) await tx.query('INSERT INTO change_set_files (change_set_id, path, op, old_blob, new_blob) VALUES ($1,$2,$3,$4,$5)', [id, r.path, r.op, r.oldBlob, r.newBlob])
  return id
}

export async function getChangeSet(id: string, tx: Tx = poolTx): Promise<StoredChangeSet | null> {
  const r = await tx.one('SELECT * FROM change_sets WHERE id=$1', [id])
  return r ? toCs(r) : null
}

export async function loadChangeFiles(repoId: string, csId: string, tx: Tx = poolTx): Promise<ChangeFile[]> {
  const rows = await tx.rows('SELECT path, op, old_blob, new_blob FROM change_set_files WHERE change_set_id=$1 ORDER BY path', [csId])
  const out: ChangeFile[] = []
  for (const r of rows) out.push({ path: r.path, op: r.op, oldContent: r.old_blob ? await getBlob(repoId, r.old_blob, tx) : null, newContent: r.new_blob ? await getBlob(repoId, r.new_blob, tx) : null })
  return out
}

export interface FileDiff { path: string; op: string; lines: UnifiedLine[]; skipped: boolean }
export const diffFor = (files: ChangeFile[]): FileDiff[] => files.map((f) => ({ path: f.path, op: f.op, ...unifiedDiff(f.oldContent, f.newContent) }))

export type MergeResult = { ok: true; commit: string; rebased: boolean; alreadyMerged: boolean } | { ok: false; reason: 'conflict'; conflicts: MergeConflict[] }

class RetryMerge extends Error {}

/**
 * Merge an approved change set into `main`. Rules: only an `approve`d change set merges; if `main` moved since its base
 * the change is re-applied with a three-way merge; a textual conflict marks it `stale` and is returned to the caller
 * (which creates a merge task); the ref moves by compare-and-swap, and losing the race triggers a retry on the new head.
 */
export async function mergeChangeSet(repoId: string, csId: string, author: string, maxTries = 15): Promise<MergeResult> {
  for (let attempt = 0; attempt < maxTries; attempt++) {
    try {
      return await withTx(async (tx) => {
        const row = await tx.one('SELECT * FROM change_sets WHERE id=$1 FOR UPDATE', [csId])
        if (!row) throw new DomainError('NOT_FOUND', 'Change set not found.')
        if (row.status === 'merged') return { ok: true as const, commit: row.result_commit as string, rebased: false, alreadyMerged: true }
        if (row.status === 'stale') throw new DomainError('CONFLICT', 'The change set is stale: its base moved and the rebase conflicted.', { code: 'stale_base' })
        if (row.status !== 'approved') throw new DomainError('INVALID_STATE', `A ${row.status} change set cannot be merged: it needs an approve verdict first.`, { code: 'not_approved' })
        const ref = await getRef(repoId, 'main', tx)
        if (!ref) throw new DomainError('INVALID_STATE', 'The repository has no main branch yet.')
        const files = await loadChangeFiles(repoId, csId, tx)
        const baseSnap = await snapshot(repoId, row.base_commit, tx)
        const theirs = applyFiles(baseSnap, files.map((f) => ({ path: f.path, op: f.op, content: f.newContent })))
        let merged: Tree
        let rebased = false
        if (ref.commit === row.base_commit) merged = theirs
        else {
          const ours = await snapshot(repoId, ref.commit, tx)
          const out = mergeTrees(baseSnap, ours, theirs)
          if (!out.clean) {
            await tx.query(`UPDATE change_sets SET status='stale', conflict=$2::jsonb WHERE id=$1`, [csId, JSON.stringify({ head: ref.commit, conflicts: out.conflicts })])
            return { ok: false as const, reason: 'conflict' as const, conflicts: out.conflicts }
          }
          merged = out.tree
          rebased = true
        }
        const tree: Files = new Map()
        for (const [p, c] of merged) tree.set(p, await putBlob(repoId, c, tx))
        const th = await putTree(repoId, tree, tx)
        const commit = await putCommit(repoId, { tree: th, parents: [ref.commit], message: `${row.summary}\n\nChange set ${csId}${rebased ? ' (rebased)' : ''}. ${'Machine-generated.'}`, author }, tx)
        if (!(await casRef(repoId, 'main', ref.version, commit.hash, tx))) throw new RetryMerge()
        await tx.query(`UPDATE change_sets SET status='merged', result_commit=$2 WHERE id=$1`, [csId, commit.hash])
        return { ok: true as const, commit: commit.hash, rebased, alreadyMerged: false }
      })
    } catch (e) {
      if (e instanceof RetryMerge) { await new Promise((r) => setTimeout(r, 3 + Math.random() * 20 * (attempt + 1))); continue }
      throw e
    }
  }
  throw new DomainError('CONFLICT', 'Could not merge: main kept moving.', { code: 'merge_contention' })
}

export async function headOf(repoId: string, tx: Tx = poolTx) {
  const ref = await getRef(repoId, 'main', tx)
  return ref ? { commit: ref.commit, version: ref.version } : null
}
