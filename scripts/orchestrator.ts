import { closePool } from '@/lib/db'
import { resumeOrphans } from '@/core/runtime'
import { runMaintenance } from '@/modules/lifecycle'
import { closeIngress } from '@/core/preview'

/**
 * Standalone orchestrator process. The web server also runs builds it starts itself; this process takes over builds
 * whose orchestrator died (their lease expired) and does the periodic housekeeping. Safe to run next to the web server:
 * the per-build lease and epoch decide which one writes.
 */
const every = (ms: number, fn: () => Promise<unknown>) => { const t = setInterval(() => { void fn().catch((e) => console.error('[orchestrator]', e)) }, ms); return t }
console.log('orchestrator: watching for builds without a live owner')
const timers = [every(2000, async () => { const n = await resumeOrphans(); if (n) console.log(`orchestrator: took over ${n} build(s)`) }), every(60_000, runMaintenance)]
const stop = async () => { timers.forEach(clearInterval); await closeIngress().catch(() => {}); await closePool(); process.exit(0) }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
