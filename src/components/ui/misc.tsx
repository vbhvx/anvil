'use client'
import { useState, type ReactNode } from 'react'
import { Copy, Check } from './icons'

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500) } catch { /* clipboard unavailable */ } }}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-2.5 text-[13px] font-medium hover:bg-surface-2">
      {done ? <Check /> : <Copy />}{done ? 'Copied' : label}
    </button>
  )
}

/** A native <dialog> confirmation: the destructive form lives inside, so it still works as a plain form. */
export function ConfirmDialog({ trigger, title, children }: { trigger: ReactNode; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-9 items-center rounded-lg border border-bad px-3 text-sm font-medium text-bad hover:bg-bad-soft">{trigger}</button>
      {open && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={title} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
          <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-lift">
            <h2 className="text-lg font-semibold">{title}</h2>
            <div className="mt-3">{children}</div>
            <button type="button" onClick={() => setOpen(false)} className="mt-3 text-sm text-muted underline">Cancel</button>
          </div>
        </div>
      )}
    </>
  )
}
