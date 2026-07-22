'use client'
import { startTransition, useActionState, useEffect, useRef, type ReactNode } from 'react'
import { buttonClass } from './button'
import { CopyButton } from './misc'
import type { ActionState } from '@/lib/server/actions'

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>

function Submit({ children, variant = 'primary', size = 'md', className, pending }: { children: ReactNode; variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md' | 'lg'; className?: string; pending: boolean }) {
  return <button type="submit" disabled={pending} aria-busy={pending} className={buttonClass(variant, size, className)}>{pending ? 'Working...' : children}</button>
}

/** A form bound to a server action: shows the action's error or message, highlights the field named in the error, resets on success. */
export function ActionForm({ action, children, submit, variant, size, resetOnSuccess = false, className, submitClassName, footer, show }: {
  action: Action; children: ReactNode; submit: ReactNode; variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md' | 'lg'
  resetOnSuccess?: boolean; className?: string; submitClassName?: string; footer?: ReactNode
  /** One-time secrets returned by the action: recovery codes (data.codes) or a new key (data.secret). */
  show?: 'codes' | 'secret'
}) {
  const [state, formAction, pending] = useActionState(action, null)
  const ref = useRef<HTMLFormElement>(null)
  useEffect(() => { if (state?.ok && resetOnSuccess) ref.current?.reset() }, [state, resetOnSuccess])
  useEffect(() => {
    if (state && !state.ok && state.field) ref.current?.querySelector<HTMLElement>(`[name="${CSS.escape(state.field)}"]`)?.focus()
  }, [state])
  return (
        <form ref={ref} onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => formAction(fd)) }} className={className} noValidate>
      {children}
      {state && !state.ok && state.error && <p role="alert" className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{state.error}</p>}
      {state?.ok && state.message && <p role="status" className="mt-3 rounded-lg bg-ok-soft px-3 py-2 text-sm text-ok">{state.message}</p>}
      {state?.ok && show === 'codes' && Array.isArray(state.data?.codes) && <ol className="mt-3 grid grid-cols-2 gap-1 rounded-lg border border-line bg-bg p-3 font-mono text-[13px]" aria-label="Recovery codes">{(state.data!.codes as string[]).map((c) => <li key={c}>{c}</li>)}</ol>}
      {state?.ok && show === 'secret' && typeof state.data?.secret === 'string' && <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg p-3"><code className="break-all font-mono text-[13px]">{state.data.secret}</code><CopyButton text={state.data.secret} /></div>}
      <div className="mt-4 flex flex-wrap items-center gap-3"><Submit pending={pending} variant={variant} size={size} className={submitClassName}>{submit}</Submit>{footer}</div>
    </form>
  )
}
