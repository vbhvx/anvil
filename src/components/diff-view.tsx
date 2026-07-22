import type { FileDiff } from '@/core/repo/changesets'

/**
 * Unified diff, one table per file. Every line is rendered as text (never as markup), has a stable id (L<n>) for
 * deep links, and the added or removed state is also written in a visually hidden prefix, not only coloured.
 */
export function DiffView({ diffs, idPrefix = '' }: { diffs: FileDiff[]; idPrefix?: string }) {
  if (!diffs.length) return <p className="text-sm text-muted">No file changes.</p>
  return (
    <div className="grid gap-4">
      {diffs.map((d) => (
        <section key={d.path} aria-label={d.path} className="overflow-hidden rounded-xl border border-line">
          <h3 className="flex items-center justify-between gap-3 border-b border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px]"><span className="min-w-0 break-all">{d.path}</span><span className="shrink-0 text-muted">{d.op}</span></h3>
          <div className="overflow-x-auto">
            <table className="diff w-full border-collapse font-mono text-[12px] leading-5">
              <tbody>
                {d.lines.map((l, i) => (
                  <tr key={i} id={l.newNo ? `${idPrefix}${d.path.replace(/[^\w]/g, '-')}-L${l.newNo}` : undefined} className={l.kind === 'add' ? 'add' : l.kind === 'del' ? 'del' : ''}>
                    <td className="ln">{l.oldNo ?? ''}</td>
                    <td className="ln">{l.newNo ?? ''}</td>
                    <td className="whitespace-pre">{l.kind === 'add' ? <span className="sr-only">added </span> : l.kind === 'del' ? <span className="sr-only">removed </span> : null}<span aria-hidden>{l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}</span>{l.text}</td>
                  </tr>
                ))}
                {d.skipped && <tr><td colSpan={3} className="px-3 py-1 text-center text-muted">Unchanged lines are collapsed.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  )
}
