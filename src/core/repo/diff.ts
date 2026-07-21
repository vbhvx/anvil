/** Line diff and three-way text merge (diff3). Pure functions, no I/O. */

export const splitLines = (text: string): string[] => (text === '' ? [] : text.split('\n'))
export const joinLines = (lines: string[]): string => lines.join('\n')

const MAX_CELLS = 16_000_000

/** Longest common subsequence as a map from index in `a` to index in `b`. Returns null when the inputs are too large to align. */
export function lcsPairs(a: string[], b: string[]): Map<number, number> | null {
  const n = a.length, m = b.length
  const out = new Map<number, number>()
  // Trim the common prefix and suffix first: most real edits are small.
  let lo = 0
  while (lo < n && lo < m && a[lo] === b[lo]) { out.set(lo, lo); lo++ }
  let ha = n, hb = m
  while (ha > lo && hb > lo && a[ha - 1] === b[hb - 1]) { ha--; hb-- }
  const rn = ha - lo, rm = hb - lo
  if (rn > 0 && rm > 0) {
    if (rn * rm > MAX_CELLS) return null
    const w = rm + 1
    const dp = new Uint32Array((rn + 1) * w)
    for (let i = rn - 1; i >= 0; i--) {
      for (let j = rm - 1; j >= 0; j--) {
        dp[i * w + j] = a[lo + i] === b[lo + j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!)
      }
    }
    let i = 0, j = 0
    while (i < rn && j < rm) {
      if (a[lo + i] === b[lo + j]) { out.set(lo + i, lo + j); i++; j++ }
      else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) i++
      else j++
    }
  }
  for (let k = 0; k < n - ha; k++) out.set(ha + k, hb + k)
  return out
}

export interface Hunk { oldStart: number; oldLines: string[]; newStart: number; newLines: string[] }

/** Changed regions between two texts (0-based line numbers). */
export function diffLines(a: string[], b: string[]): Hunk[] {
  const pairs = lcsPairs(a, b)
  if (!pairs) return [{ oldStart: 0, oldLines: a, newStart: 0, newLines: b }]
  const hunks: Hunk[] = []
  let i = 0, j = 0
  const flush = (ni: number, nj: number) => {
    if (ni > i || nj > j) hunks.push({ oldStart: i, oldLines: a.slice(i, ni), newStart: j, newLines: b.slice(j, nj) })
  }
  for (const [ai, bj] of [...pairs.entries()].sort((x, y) => x[0] - y[0])) {
    flush(ai, bj)
    i = ai + 1
    j = bj + 1
  }
  flush(a.length, b.length)
  return hunks
}

export interface DiffStats { additions: number; deletions: number }
export function diffStats(a: string | null, b: string | null): DiffStats {
  const h = diffLines(splitLines(a ?? ''), splitLines(b ?? ''))
  return { additions: h.reduce((n, x) => n + x.newLines.length, 0), deletions: h.reduce((n, x) => n + x.oldLines.length, 0) }
}

export interface UnifiedLine { kind: 'ctx' | 'add' | 'del'; text: string; oldNo: number | null; newNo: number | null }

/** Unified diff as structured lines with `context` lines around each hunk; used by the diff viewer, which renders every line as text. */
export function unifiedDiff(a: string | null, b: string | null, context = 3): { lines: UnifiedLine[]; skipped: boolean } {
  const al = splitLines(a ?? ''), bl = splitLines(b ?? '')
  const full: UnifiedLine[] = []
  let ai = 0, bi = 0
  const ctx = (to: number) => { while (ai < to) { full.push({ kind: 'ctx', text: al[ai]!, oldNo: ai + 1, newNo: bi + 1 }); ai++; bi++ } }
  for (const h of diffLines(al, bl)) {
    ctx(h.oldStart)
    for (const l of h.oldLines) { full.push({ kind: 'del', text: l, oldNo: ai + 1, newNo: null }); ai++ }
    for (const l of h.newLines) { full.push({ kind: 'add', text: l, oldNo: null, newNo: bi + 1 }); bi++ }
  }
  ctx(al.length)
  const keep = new Array<boolean>(full.length).fill(false)
  full.forEach((l, i) => { if (l.kind !== 'ctx') for (let k = Math.max(0, i - context); k <= Math.min(full.length - 1, i + context); k++) keep[k] = true })
  const lines = full.filter((_, i) => keep[i])
  return { lines, skipped: lines.length < full.length }
}

export interface Merge3Result { text: string; conflicts: number; conflictBlocks: { ours: string[]; theirs: string[]; base: string[] }[] }

const same = (x: string[], y: string[]) => x.length === y.length && x.every((l, i) => l === y[i])

/**
 * diff3 merge. Chunks between lines that all three versions agree on are resolved independently:
 * a side that did not change the chunk yields to the side that did; identical edits collapse; anything else is a conflict
 * (including two different insertions at the same spot).
 */
export function merge3(baseText: string, oursText: string, theirsText: string): Merge3Result {
  if (oursText === theirsText) return { text: oursText, conflicts: 0, conflictBlocks: [] }
  if (oursText === baseText) return { text: theirsText, conflicts: 0, conflictBlocks: [] }
  if (theirsText === baseText) return { text: oursText, conflicts: 0, conflictBlocks: [] }
  const base = splitLines(baseText), ours = splitLines(oursText), theirs = splitLines(theirsText)
  const mo = lcsPairs(base, ours), mt = lcsPairs(base, theirs)
  if (!mo || !mt) return { text: oursText, conflicts: 1, conflictBlocks: [{ ours, theirs, base }] }
  const out: string[] = []
  const blocks: Merge3Result['conflictBlocks'] = []
  let pb = -1, po = -1, pt = -1
  const chunk = (bEnd: number, oEnd: number, tEnd: number) => {
    const b = base.slice(pb + 1, bEnd), o = ours.slice(po + 1, oEnd), t = theirs.slice(pt + 1, tEnd)
    if (same(o, t)) out.push(...o)
    else if (same(o, b)) out.push(...t)
    else if (same(t, b)) out.push(...o)
    else {
      blocks.push({ ours: o, theirs: t, base: b })
      out.push('<<<<<<< ours', ...o, '=======', ...t, '>>>>>>> theirs')
    }
  }
  for (let i = 0; i < base.length; i++) {
    const o = mo.get(i), t = mt.get(i)
    if (o === undefined || t === undefined) continue
    chunk(i, o, t)
    out.push(base[i]!)
    pb = i; po = o; pt = t
  }
  chunk(base.length, ours.length, theirs.length)
  return { text: joinLines(out), conflicts: blocks.length, conflictBlocks: blocks }
}
