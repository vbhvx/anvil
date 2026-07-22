import Link from 'next/link'
import { ActionForm } from '@/components/ui/action-form'
import { Textarea } from '@/components/ui/field'

export const kindOrder = ['story', 'constraint', 'nfr', 'non_goal'] as const
const KIND: Record<string, string> = { story: 'User stories', constraint: 'Constraints', nfr: 'Non-functional requirements', non_goal: 'Non-goals' }

export function ReqChip({ ws, proj, refId }: { ws: string; proj: string; refId: string }) {
  return <Link href={`/app/${ws}/projects/${proj}/spec#${refId}`} className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[12px] text-ink-2 hover:text-accent">{refId}</Link>
}

type Req = { id: string; ref: string; kind: string; statement: string; acceptance: { text: string }[]; priority: number }

/** Requirements grouped by kind. When editable, one form edits statements and acceptance criteria and can remove entries. */
export function RequirementList({ reqs, editable, action }: { reqs: Req[]; editable: boolean; version: number; action: Parameters<typeof ActionForm>[0]['action'] }) {
  const body = kindOrder.map((k) => {
    const group = reqs.filter((r) => r.kind === k)
    if (!group.length) return null
    return (
      <section key={k} aria-label={KIND[k]} className="mb-5">
        <h3 className="mb-2 text-sm font-semibold uppercase-none text-ink-2">{KIND[k]}</h3>
        <ul className="grid gap-3">
          {group.map((r) => (
            <li key={r.id} id={r.ref} className="rounded-xl border border-line p-3 target:border-accent">
              <div className="flex items-start gap-3"><span className="mt-0.5 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[12px]">{r.ref}</span>
                {editable ? <textarea name={`statement:${r.ref}`} defaultValue={r.statement} rows={2} aria-label={`Statement of ${r.ref}`} className="min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-2 py-1 text-sm" /> : <p className="min-w-0 flex-1">{r.statement}</p>}
              </div>
              {editable ? (
                <div className="mt-2 grid gap-2"><Textarea name={`acceptance:${r.ref}`} defaultValue={r.acceptance.map((a) => a.text).join('\n')} rows={Math.max(2, r.acceptance.length)} aria-label={`Acceptance criteria of ${r.ref}, one per line`} className="!min-h-0 text-[13px]" />
                  <label className="flex items-center gap-2 text-[13px] text-ink-2"><input type="checkbox" name={`remove:${r.ref}`} className="size-4 accent-[var(--accent)]" />Remove {r.ref} from the next version</label></div>
              ) : r.acceptance.length > 0 && <ul className="mt-2 grid list-disc gap-1 pl-9 text-[13px] text-ink-2">{r.acceptance.map((a, i) => <li key={i}>{a.text}</li>)}</ul>}
            </li>
          ))}
        </ul>
      </section>
    )
  })
  if (!editable) return <div>{body}</div>
  return <ActionForm action={action} submit="Save as the next version" variant="secondary" size="sm" className="">{body}</ActionForm>
}
