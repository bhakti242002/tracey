export const fmt = (n: number) => n.toLocaleString('en-US')

/** 52403 -> "52.4k" */
export const compact = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}k` : String(n)

export const pct = (ratio: number) => `${(ratio * 100).toFixed(ratio > 0 && ratio < 0.1 ? 1 : 0)}%`

export function duration(ms: number | null): string {
  if (ms === null || ms < 0) return '—'
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

/** Offset of a step from the session start, e.g. "+3m 12s". */
export function offset(ts: string | undefined, startTs: string | undefined): string | null {
  if (!ts || !startTs) return null
  const d = Date.parse(ts) - Date.parse(startTs)
  return Number.isNaN(d) ? null : `+${duration(d)}`
}
