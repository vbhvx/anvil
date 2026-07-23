import { describe, expect, it } from 'vitest'
import { diffLines, diffStats, lcsPairs, merge3, splitLines, unifiedDiff } from '@/core/repo/diff'
import { mergeTrees } from '@/core/repo/merge'
import { resolveMarkers } from '@/core/agents/mock'

const lines = (n: number, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`)
const join = (l: string[]) => l.join('\n')

/** Small deterministic PRNG so the property tests are repeatable. */
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 } }

describe('line diff', () => {
  it('finds changed regions and counts additions and deletions', () => {
    const a = splitLines('a\nb\nc\nd'), b = splitLines('a\nB\nc\nd\ne')
    expect(diffLines(a, b).map((h) => [h.oldLines, h.newLines])).toEqual([[['b'], ['B']], [[], ['e']]])
    expect(diffStats('a\nb', 'a\nc\nd')).toEqual({ additions: 2, deletions: 1 })
    expect(diffStats(null, 'x\ny')).toEqual({ additions: 2, deletions: 0 })
  })
  it('lcs keeps the common prefix and suffix', () => {
    const m = lcsPairs(['a', 'b', 'c'], ['a', 'x', 'c'])!
    expect([...m.entries()]).toEqual([[0, 0], [2, 2]])
  })
  it('renders a unified diff with context and line numbers', () => {
    const old = join(lines(20)), neu = old.replace('line 10', 'line TEN')
    const d = unifiedDiff(old, neu, 2)
    expect(d.lines.filter((l) => l.kind !== 'ctx').map((l) => [l.kind, l.text])).toEqual([['del', 'line 10'], ['add', 'line TEN']])
    expect(d.lines.find((l) => l.kind === 'add')!.newNo).toBe(10)
    expect(d.skipped).toBe(true)
    expect(d.lines.length).toBe(6)
  })
})

describe('three-way text merge', () => {
  const base = join(lines(10))
  it('takes the side that changed, and keeps identical edits once', () => {
    const ours = base.replace('line 2', 'two'), theirs = base.replace('line 9', 'nine')
    expect(merge3(base, ours, theirs)).toMatchObject({ conflicts: 0, text: base.replace('line 2', 'two').replace('line 9', 'nine') })
    expect(merge3(base, ours, ours).text).toBe(ours)
  })
  it('reports a conflict when both sides change the same line differently', () => {
    const r = merge3(base, base.replace('line 5', 'ours'), base.replace('line 5', 'theirs'))
    expect(r.conflicts).toBe(1)
    expect(r.text).toContain('<<<<<<< ours\nours\n=======\ntheirs\n>>>>>>> theirs')
    expect(r.conflictBlocks[0]).toMatchObject({ ours: ['ours'], theirs: ['theirs'], base: ['line 5'] })
  })
  it('two different insertions at the same spot conflict (the registry-line case)', () => {
    const src = 'import a\n// ANCHOR\nfn() {}'
    const r = merge3(src, src.replace('// ANCHOR', 'import b\n// ANCHOR'), src.replace('// ANCHOR', 'import c\n// ANCHOR'))
    expect(r.conflicts).toBe(1)
    expect(resolveMarkers(r.text)).toContain('import b')
    expect(resolveMarkers(r.text)).toContain('import c')
    expect(resolveMarkers(r.text)).not.toContain('<<<<<<<')
  })
  it('merge of non-overlapping edits commutes (property test over random edits)', () => {
    const rand = rng(42)
    for (let run = 0; run < 200; run++) {
      const n = 12 + Math.floor(rand() * 20)
      const b = lines(n)
      // two edit sets on disjoint, non-adjacent line ranges
      const cut = 3 + Math.floor(rand() * (n - 6))
      const edit = (arr: string[], lo: number, hi: number, tag: string) => {
        const out = [...arr]
        const i = lo + Math.floor(rand() * (hi - lo))
        const kind = Math.floor(rand() * 3)
        if (kind === 0) out[i] = `${tag} changed ${i}`
        else if (kind === 1) out.splice(i, 0, `${tag} inserted ${i}`)
        else out.splice(i, 1)
        return out
      }
      const A = edit(b, 0, cut - 1, 'A'), B = edit(b, cut + 1, n - 1, 'B')
      const m1 = merge3(join(b), join(A), join(B)), m2 = merge3(join(b), join(B), join(A))
      expect(m1.conflicts + m2.conflicts).toBe(0)
      expect(m1.text).toBe(m2.text)
    }
  })
})

describe('tree merge', () => {
  const t = (o: Record<string, string>) => new Map(Object.entries(o))
  it('combines untouched, one-sided and identical changes', () => {
    const base = t({ 'a.ts': '1', 'b.ts': '2', 'c.ts': '3' })
    const r = mergeTrees(base, t({ 'a.ts': 'A', 'b.ts': '2', 'c.ts': '3', 'new.ts': 'n' }), t({ 'a.ts': '1', 'b.ts': 'B', 'c.ts': '3' }))
    expect(r.clean).toBe(true)
    expect([...r.tree.entries()].sort()).toEqual([['a.ts', 'A'], ['b.ts', 'B'], ['c.ts', '3'], ['new.ts', 'n']])
  })
  it('flags modify/delete and add/add conflicts', () => {
    const base = t({ 'a.ts': '1' })
    expect(mergeTrees(base, t({ 'a.ts': '2' }), t({})).conflicts[0]).toMatchObject({ path: 'a.ts', kind: 'modify_delete' })
    expect(mergeTrees(t({}), t({ 'n.ts': 'x' }), t({ 'n.ts': 'y' })).conflicts[0]).toMatchObject({ path: 'n.ts', kind: 'add_add' })
    expect(mergeTrees(t({}), t({ 'n.ts': 'x' }), t({ 'n.ts': 'x' })).clean).toBe(true)
  })
})
