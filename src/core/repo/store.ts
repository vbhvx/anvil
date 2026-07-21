import { createHash } from 'node:crypto'
import { poolTx, type Tx } from '@/lib/db'
import { DomainError } from '@/lib/errors'
import { newId } from '@/lib/ids'

/**
 * Virtual repository: content-addressed blobs and trees plus commits and CAS-updated refs, all in Postgres.
 * A tree is a flat, sorted path -> blob-hash map (diffs and merges are O(paths)). Hashes include the repo id.
 */
export type Files = Map<string, string> // path -> blob hash

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export const blobHash = (repoId: string, content: string) => sha(`${repoId}\0blob\0${content}`)
const treeContent = (files: Files) => [...files.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([p, h]) => `${h} ${p}`).join('\n')
export const treeHash = (repoId: string, files: Files) => sha(`${repoId}\0tree\0${treeContent(files)}`)
export const commitHash = (repoId: string, tree: string, parents: string[], message: string, author: string, at: string) => sha(`${repoId}\0commit\0${tree}\0${parents.join(',')}\0${author}\0${at}\0${message}`)

export async function createRepo(projectId: string, tx: Tx = poolTx): Promise<string> {
  const id = newId('repo')
  await tx.query('INSERT INTO repos (id, project_id) VALUES ($1,$2)', [id, projectId])
  await tx.query('UPDATE projects SET repo_id=$2 WHERE id=$1', [projectId, id])
  return id
}

export async function putBlob(repoId: string, content: string, tx: Tx = poolTx): Promise<string> {
  const hash = blobHash(repoId, content)
  await tx.query(`INSERT INTO repo_objects (repo_id, hash, kind, size, content) VALUES ($1,$2,'blob',$3,$4) ON CONFLICT DO NOTHING`, [repoId, hash, Buffer.byteLength(content), content])
  return hash
}

export async function getBlob(repoId: string, hash: string, tx: Tx = poolTx): Promise<string> {
  const r = await tx.one(`SELECT content FROM repo_objects WHERE repo_id=$1 AND hash=$2 AND kind='blob'`, [repoId, hash])
  if (!r) throw new DomainError('NOT_FOUND', 'Blob not found.')
  return r.content as string
}

export async function putTree(repoId: string, files: Files, tx: Tx = poolTx): Promise<string> {
  const content = treeContent(files)
  const hash = treeHash(repoId, files)
  await tx.query(`INSERT INTO repo_objects (repo_id, hash, kind, size, content) VALUES ($1,$2,'tree',$3,$4) ON CONFLICT DO NOTHING`, [repoId, hash, Buffer.byteLength(content), content])
  return hash
}

export async function getTree(repoId: string, hash: string, tx: Tx = poolTx): Promise<Files> {
  const r = await tx.one(`SELECT content FROM repo_objects WHERE repo_id=$1 AND hash=$2 AND kind='tree'`, [repoId, hash])
  if (!r) throw new DomainError('NOT_FOUND', 'Tree not found.')
  const files: Files = new Map()
  for (const line of String(r.content).split('\n')) {
    if (!line) continue
    const i = line.indexOf(' ')
    files.set(line.slice(i + 1), line.slice(0, i))
  }
  return files
}

export interface Commit { hash: string; treeHash: string; parents: string[]; message: string; authorRef: string; createdAt: Date }

export async function putCommit(repoId: string, input: { tree: string; parents: string[]; message: string; author: string }, tx: Tx = poolTx): Promise<Commit> {
  const at = new Date()
  const hash = commitHash(repoId, input.tree, input.parents, input.message, input.author, at.toISOString() + Math.random().toString(36).slice(2, 6))
  await tx.query('INSERT INTO commits (repo_id, hash, tree_hash, parents, message, author_ref, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)', [repoId, hash, input.tree, input.parents, input.message, input.author, at])
  return { hash, treeHash: input.tree, parents: input.parents, message: input.message, authorRef: input.author, createdAt: at }
}

const toCommit = (r: any): Commit => ({ hash: r.hash, treeHash: r.tree_hash, parents: r.parents, message: r.message, authorRef: r.author_ref, createdAt: r.created_at })

export async function getCommit(repoId: string, hash: string, tx: Tx = poolTx): Promise<Commit | null> {
  const r = await tx.one('SELECT * FROM commits WHERE repo_id=$1 AND hash=$2', [repoId, hash])
  return r ? toCommit(r) : null
}

/** Accepts a full hash, a unique prefix of at least 7 characters, or a ref name. */
export async function resolveRef(repoId: string, ref: string, tx: Tx = poolTx): Promise<string | null> {
  const byName = await tx.one('SELECT commit_hash FROM refs WHERE repo_id=$1 AND name=$2', [repoId, ref])
  if (byName) return byName.commit_hash
  if (!/^[0-9a-f]{7,64}$/.test(ref)) return null
  const rows = await tx.rows('SELECT hash FROM commits WHERE repo_id=$1 AND hash LIKE $2 LIMIT 2', [repoId, `${ref}%`])
  return rows.length === 1 ? rows[0].hash : null
}

export async function listCommits(repoId: string, from: string, limit = 50, tx: Tx = poolTx): Promise<Commit[]> {
  const out: Commit[] = []
  let cur: string | undefined = from
  const seen = new Set<string>()
  while (cur && out.length < limit && !seen.has(cur)) {
    seen.add(cur)
    const c = await getCommit(repoId, cur, tx)
    if (!c) break
    out.push(c)
    cur = c.parents[0]
  }
  return out
}

export async function getRef(repoId: string, name: string, tx: Tx = poolTx): Promise<{ commit: string; version: number } | null> {
  const r = await tx.one('SELECT commit_hash, version FROM refs WHERE repo_id=$1 AND name=$2', [repoId, name])
  return r ? { commit: r.commit_hash, version: r.version } : null
}

/** Move a ref with compare-and-swap on its version. Returns false when someone else moved it first. */
export async function casRef(repoId: string, name: string, expectedVersion: number | null, commit: string, tx: Tx = poolTx): Promise<boolean> {
  if (expectedVersion === null) {
    const r = await tx.one('INSERT INTO refs (repo_id, name, commit_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING version', [repoId, name, commit])
    return Boolean(r)
  }
  const r = await tx.one('UPDATE refs SET commit_hash=$4, version=version+1 WHERE repo_id=$1 AND name=$2 AND version=$3 RETURNING version', [repoId, name, expectedVersion, commit])
  return Boolean(r)
}

/** Read every file of a commit as text. */
export async function snapshot(repoId: string, commit: string, tx: Tx = poolTx): Promise<Map<string, string>> {
  const c = await getCommit(repoId, commit, tx)
  if (!c) throw new DomainError('NOT_FOUND', 'Commit not found.')
  const tree = await getTree(repoId, c.treeHash, tx)
  const hashes = [...new Set(tree.values())]
  const rows = hashes.length ? await tx.rows(`SELECT hash, content FROM repo_objects WHERE repo_id=$1 AND kind='blob' AND hash = ANY($2)`, [repoId, hashes]) : []
  const byHash = new Map<string, string>(rows.map((r) => [r.hash as string, r.content as string]))
  const out = new Map<string, string>()
  for (const [path, h] of tree) out.set(path, byHash.get(h) ?? '')
  return out
}

export interface TreeChange { path: string; op: 'add' | 'modify' | 'delete'; oldBlob: string | null; newBlob: string | null }

/** Paths that differ between two trees. */
export function diffTrees(a: Files, b: Files): TreeChange[] {
  const out: TreeChange[] = []
  for (const [p, h] of b) {
    const old = a.get(p)
    if (old === undefined) out.push({ path: p, op: 'add', oldBlob: null, newBlob: h })
    else if (old !== h) out.push({ path: p, op: 'modify', oldBlob: old, newBlob: h })
  }
  for (const [p, h] of a) if (!b.has(p)) out.push({ path: p, op: 'delete', oldBlob: h, newBlob: null })
  return out.sort((x, y) => (x.path < y.path ? -1 : 1))
}
