'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

/**
 * Keeps a server-rendered page current. Subscribes to the build's event stream (server-sent events, resumable with
 * Last-Event-ID); each message is only a hint that something changed, and the page re-renders from the database.
 * On any stream error it falls back to polling.
 */
export function LiveRefresh({ ws, build, active = true }: { ws: string; build: string; active?: boolean }) {
  const router = useRouter()
  const [live, setLive] = useState(false)
  const last = useRef(0)
  useEffect(() => {
    if (!active) return
    let es: EventSource | null = null
    let poll: ReturnType<typeof setInterval> | null = null
    const refresh = () => { const now = Date.now(); if (now - last.current > 700) { last.current = now; router.refresh() } }
    const startPoll = () => { if (!poll) poll = setInterval(() => { if (document.visibilityState === 'visible') refresh() }, 3000) }
    try {
      es = new EventSource(`/api/builds/${encodeURIComponent(build)}/stream?ws=${encodeURIComponent(ws)}`)
      es.onopen = () => setLive(true)
      es.addEventListener('change', refresh)
      es.addEventListener('end', () => { refresh(); es?.close(); setLive(false) })
      es.onerror = () => { setLive(false); startPoll() }
    } catch { startPoll() }
    return () => { es?.close(); if (poll) clearInterval(poll) }
  }, [ws, build, active, router])
  if (!active) return null
  return <span className="inline-flex items-center gap-1.5 text-[13px] text-muted" role="status"><span aria-hidden className={`size-2 rounded-full ${live ? 'bg-ok' : 'bg-line-strong'}`} />{live ? 'Live' : 'Refreshing every 3 s'}</span>
}
