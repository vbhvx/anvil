export interface GraphNode { key: string; title: string; status?: string; deps: string[]; kind?: string }
export interface Placed extends GraphNode { x: number; y: number; layer: number }
export interface Layout { nodes: Placed[]; edges: { from: Placed; to: Placed }[]; width: number; height: number }

export const NODE_W = 150
export const NODE_H = 44
const GAP_X = 52
const GAP_Y = 16

/** Layer by longest dependency path, then stack each layer vertically. Unknown dependencies are ignored. */
export function layoutGraph(input: GraphNode[]): Layout {
  const byKey = new Map(input.map((n) => [n.key, n]))
  const layer = new Map<string, number>()
  const depth = (k: string, seen = new Set<string>()): number => {
    if (layer.has(k)) return layer.get(k)!
    if (seen.has(k)) return 0
    seen.add(k)
    const d = byKey.get(k)!.deps.filter((x) => byKey.has(x))
    const v = d.length ? 1 + Math.max(...d.map((x) => depth(x, seen))) : 0
    layer.set(k, v)
    return v
  }
  input.forEach((n) => depth(n.key))
  const cols = new Map<number, GraphNode[]>()
  for (const n of input) cols.set(layer.get(n.key)!, [...(cols.get(layer.get(n.key)!) ?? []), n])
  const maxRows = Math.max(1, ...[...cols.values()].map((c) => c.length))
  const placed = new Map<string, Placed>()
  for (const [l, nodes] of cols) {
    const offset = ((maxRows - nodes.length) * (NODE_H + GAP_Y)) / 2
    nodes.forEach((n, i) => placed.set(n.key, { ...n, layer: l, x: l * (NODE_W + GAP_X), y: offset + i * (NODE_H + GAP_Y) }))
  }
  const nodes = [...placed.values()]
  const edges = nodes.flatMap((n) => n.deps.filter((d) => placed.has(d)).map((d) => ({ from: placed.get(d)!, to: n })))
  const layers = Math.max(0, ...cols.keys()) + 1
  return { nodes, edges, width: layers * NODE_W + (layers - 1) * GAP_X, height: maxRows * NODE_H + (maxRows - 1) * GAP_Y }
}
