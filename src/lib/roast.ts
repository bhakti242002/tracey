import type { SessionSummary } from '../parsers'
import { pct } from './format'

export interface Verdict {
  title: string
  note: string
}

/** The ink stamp on the receipt. Rules are checked in order; the first match wins. */
export function roast(s: SessionSummary): Verdict {
  if (s.thrashLoops > 0) return { title: 'PANIC DEBUGGER', note: `${s.thrashLoops} thrash ${s.thrashLoops === 1 ? 'loop' : 'loops'}` }
  if (s.failedRuns >= 2) return { title: 'PANIC DEBUGGER', note: `${s.failedRuns} failed runs` }
  if (s.wastedReads >= 3) return { title: 'GOLDFISH MEMORY', note: `${s.wastedReads} wasted reads` }
  if (s.failedRuns === 0 && s.wastedReads === 0 && s.steps < 20) return { title: 'CLEAN SURGEON', note: `${s.steps} steps, no oops` }
  if (s.cacheHitRatio >= 0.9) return { title: 'CACHE WIZARD', note: `${pct(s.cacheHitRatio)} from cache` }
  const oops = s.failedRuns + s.wastedReads + s.thrashLoops
  return { title: 'PAID IN TOKENS', note: oops ? `${oops} oops on file` : 'no oops' }
}
