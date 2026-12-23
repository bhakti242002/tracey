// Estimated API cost of a session, from the usage Claude Code records on each call.
import type { CallUsage, TraceSession } from '../parsers'

export type PresetId = 'sonnet' | 'opus'

/** First-party API list prices in USD per million tokens (Claude API docs, Dec 2026). */
export const PRESETS: Record<PresetId, { label: string; input: number; output: number }> = {
  sonnet: { label: 'Sonnet 5.6', input: 2, output: 10 },
  opus: { label: 'Opus 5.6', input: 4, output: 20 },
}

// Cache pricing as multiples of the base input price.
const CACHE_READ = 0.1
const CACHE_WRITE_5M = 1.25
const CACHE_WRITE_1H = 2

const MTOK = 1_000_000

function callCost(u: CallUsage, p: (typeof PRESETS)[PresetId]): number {
  return (
    (u.input * p.input +
      u.cacheRead * p.input * CACHE_READ +
      u.cacheWrite5m * p.input * CACHE_WRITE_5M +
      u.cacheWrite1h * p.input * CACHE_WRITE_1H +
      u.output * p.output) /
    MTOK
  )
}

/** What the same call would cost with no prompt caching: every context token billed as fresh input. */
function uncachedCost(u: CallUsage, p: (typeof PRESETS)[PresetId]): number {
  return ((u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h) * p.input + u.output * p.output) / MTOK
}

export interface CostEstimate {
  total: number
  /** Positive when caching saved money; negative when cache writes cost more than reads saved. */
  savedByCache: number
  /** Cost of the API calls that made a wasted read or ran a command that failed. */
  wasted: number
}

export function estimateCost(trace: TraceSession, preset: PresetId): CostEstimate {
  const p = PRESETS[preset]
  let total = 0
  let uncached = 0
  for (const u of trace.calls.values()) {
    total += callCost(u, p)
    uncached += uncachedCost(u, p)
  }
  // Context bloat isn't waste in itself (the output may have been needed), so it doesn't count here.
  const isWaste = (s: TraceSession['steps'][number]) => s.flags.some((f) => f.type !== 'CONTEXT_BLOAT')
  const oopsCalls = new Set(trace.steps.filter((s) => isWaste(s) && s.callId).map((s) => s.callId!))
  let wasted = 0
  for (const id of oopsCalls) {
    const u = trace.calls.get(id)
    if (u) wasted += callCost(u, p)
  }
  return { total, savedByCache: uncached - total, wasted }
}

/** Pick the preset matching the session's model, so the first number shown is the likeliest one. */
export function defaultPreset(model: string | null): PresetId {
  return model && /opus|fable|mythos/i.test(model) ? 'opus' : 'sonnet'
}

export function usd(n: number): string {
  const a = Math.abs(n)
  const s = a > 0 && a < 0.01 ? a.toFixed(4) : a.toFixed(2)
  return `${n < 0 ? '-' : ''}$${s}`
}
