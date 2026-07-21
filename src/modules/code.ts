import { DomainError } from '@/lib/errors'
import { getBlob, getCommit, getTree, listCommits, resolveRef } from '@/core/repo/store'
import { normalizePath } from '@/core/repo/validate'

/** Repository browsing over the virtual repo: ref -> commit -> tree -> blob. */
export async function resolveCommit(repoId: string, ref = 'main') {
  const hash = await resolveRef(repoId, ref)
  if (!hash) throw new DomainError('NOT_FOUND', 'Unknown ref or commit.')
  const c = await getCommit(repoId, hash)
  if (!c) throw new DomainError('NOT_FOUND', 'Commit not found.')
  return c
}

export async function listDir(repoId: string, ref: string, dir: string) {
  const c = await resolveCommit(repoId, ref)
  const tree = await getTree(repoId, c.treeHash)
  const prefix = dir ? normalizePath(dir) + '/' : ''
  const entries = new Map<string, { name: string; type: 'dir' | 'file'; path: string }>()
  for (const p of tree.keys()) {
    if (!p.startsWith(prefix)) continue
    const rest = p.slice(prefix.length)
    const i = rest.indexOf('/')
    const name = i < 0 ? rest : rest.slice(0, i)
    entries.set(name, { name, type: i < 0 ? 'file' : 'dir', path: prefix + name })
  }
  return { commit: c, entries: [...entries.values()].sort((a, b) => (a.type === b.type ? (a.name < b.name ? -1 : 1) : a.type === 'dir' ? -1 : 1)) }
}

export async function readFile(repoId: string, ref: string, path: string) {
  const c = await resolveCommit(repoId, ref)
  const tree = await getTree(repoId, c.treeHash)
  const p = normalizePath(path)
  const h = tree.get(p)
  if (!h) return { commit: c, kind: 'missing' as const, path: p }
  return { commit: c, kind: 'file' as const, path: p, content: await getBlob(repoId, h) }
}

export const commitLog = async (repoId: string, ref: string, limit = 30) => listCommits(repoId, (await resolveCommit(repoId, ref)).hash, limit)
