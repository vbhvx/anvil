import { layoutGraph, NODE_H, NODE_W, type GraphNode } from '@/lib/graph-layout'

const TONE: Record<string, { fill: string; stroke: string; label: string }> = {
  done: { fill: 'var(--ok-soft)', stroke: 'var(--ok)', label: 'done' },
  merged: { fill: 'var(--ok-soft)', stroke: 'var(--ok)', label: 'done' },
  running: { fill: 'var(--accent-soft)', stroke: 'var(--accent)', label: 'running' },
  in_review: { fill: 'var(--info-soft)', stroke: 'var(--info)', label: 'in review' },
  ready: { fill: 'var(--surface)', stroke: 'var(--ink-2)', label: 'ready' },
  blocked: { fill: 'var(--surface)', stroke: 'var(--line-strong)', label: 'blocked' },
  failed: { fill: 'var(--bad-soft)', stroke: 'var(--bad)', label: 'failed' },
  cancelled: { fill: 'var(--surface-2)', stroke: 'var(--line-strong)', label: 'cancelled' },
  planned: { fill: 'var(--surface)', stroke: 'var(--line-strong)', label: '' },
}
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/**
 * The task graph as SVG. Each node carries its key, a short title and its state in words. A list with the same
 * information is always rendered next to it by the pages that use this (the graph is not the only way to read the plan).
 */
export function TaskGraph({ nodes, animate = false, label = 'Task graph' }: { nodes: GraphNode[]; animate?: boolean; label?: string }) {
  const L = layoutGraph(nodes)
  const pad = 6
  return (
    <div className="overflow-x-auto">
      <svg role="img" aria-label={`${label}: ${nodes.length} tasks`} viewBox={`${-pad} ${-pad} ${L.width + pad * 2} ${L.height + pad * 2}`} width={L.width + pad * 2} height={L.height + pad * 2} className="max-w-none">
        <defs><marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 8 4 0 8Z" fill="var(--line-strong)" /></marker></defs>
        {L.edges.map((e, i) => {
          const x1 = e.from.x + NODE_W, y1 = e.from.y + NODE_H / 2, x2 = e.to.x, y2 = e.to.y + NODE_H / 2, mx = (x1 + x2) / 2
          const len = Math.hypot(x2 - x1, y2 - y1) * 1.2
          return <path key={i} d={`M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`} fill="none" stroke="var(--line-strong)" strokeWidth="1.5" markerEnd="url(#arr)" className={animate ? 'dag-edge' : undefined} style={animate ? ({ '--len': len, animationDelay: `${e.from.layer * 0.25}s` } as React.CSSProperties) : undefined} />
        })}
        {L.nodes.map((n) => {
          const t = TONE[n.status ?? 'planned'] ?? TONE.planned!
          return (
            <g key={n.key} transform={`translate(${n.x} ${n.y})`}>
              <title>{`${n.key}: ${n.title}${t.label ? ` (${t.label})` : ''}`}</title>
              <rect width={NODE_W} height={NODE_H} rx="8" fill={t.fill} stroke={t.stroke} strokeWidth="1.5" className={animate ? 'dag-node-lit' : undefined} style={animate ? ({ '--node-fill': t.fill, '--node-stroke': t.stroke, animationDelay: `${n.layer * 0.25 + 0.2}s` } as React.CSSProperties) : undefined} />
              <text x="10" y="18" fontSize="12" fontWeight="600" fill="var(--ink)" fontFamily="var(--font-mono)">{clip(n.key, 19)}</text>
              <text x="10" y="34" fontSize="11" fill="var(--ink-2)">{clip(n.title, 22)}{t.label ? ` · ${t.label}` : ''}</text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
