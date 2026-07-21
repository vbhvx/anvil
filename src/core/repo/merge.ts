import { merge3 } from './diff'

export type Tree = Map<string, string> // path -> content

export interface MergeConflict { path: string; kind: 'content' | 'modify_delete' | 'add_add'; merged?: string; ours: string | null; theirs: string | null; base: string | null }
export interface MergeOutcome { tree: Tree; conflicts: MergeConflict[]; clean: boolean }

/**
 * Three-way merge of whole trees. `ours` is the current head, `theirs` the change being merged, `base` the commit the
 * change was written against. Per path: untouched on one side -> take the other; same edit on both -> keep; otherwise
 * a text merge, with conflicts reported (and the conflicted text, with markers, returned in `merged`).
 */
export function mergeTrees(base: Tree, ours: Tree, theirs: Tree): MergeOutcome {
  const paths = new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])
  const tree: Tree = new Map()
  const conflicts: MergeConflict[] = []
  for (const p of [...paths].sort()) {
    const b = base.get(p) ?? null, o = ours.get(p) ?? null, t = theirs.get(p) ?? null
    let result: string | null
    if (o === t) result = o
    else if (o === b) result = t
    else if (t === b) result = o
    else if (o === null || t === null) {
      conflicts.push({ path: p, kind: 'modify_delete', ours: o, theirs: t, base: b })
      result = o ?? t
    } else {
      const m = merge3(b ?? '', o, t)
      if (m.conflicts) {
        conflicts.push({ path: p, kind: b === null ? 'add_add' : 'content', merged: m.text, ours: o, theirs: t, base: b })
        result = m.text
      } else result = m.text
    }
    if (result !== null) tree.set(p, result)
  }
  return { tree, conflicts, clean: conflicts.length === 0 }
}
