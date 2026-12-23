import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useRef, useState } from 'react'
import type { TraceStep } from '../parsers'
import { fmt } from '../lib/format'

interface Props {
  steps: TraceStep[]
  peak: number
  current: number
  onSeek: (i: number) => void
  /** Changes whenever the bars should replay their entrance (new file, filter change). */
  animationKey: string
}

const SEGMENTS = [
  { key: 'cacheRead', label: 'Cache read', className: 'bg-cache-read' },
  { key: 'cacheWrite', label: 'Cache write', className: 'bg-cache-write' },
  { key: 'input', label: 'Fresh input', className: 'bg-fresh' },
] as const

export function ContextChart({ steps, peak, current, onSeek, animationKey }: Props) {
  const reduce = useReducedMotion()
  const wrapRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<{ i: number; x: number } | null>(null)
  const n = steps.length
  // One orchestrated entrance; skip the stagger on very long sessions.
  const stagger = reduce || n > 600 ? 0 : Math.min(0.012, 0.7 / Math.max(n, 1))

  const hovered = hover ? steps[hover.i] : null
  const wrapWidth = wrapRef.current?.clientWidth ?? 0

  return (
    <figure className="card shrink-0 p-3.5 sm:p-4">
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <span className="text-sm font-bold">Context per step</span>
        <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          {SEGMENTS.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5">
              <span className={`h-2.5 w-2.5 rounded-[2px] border border-ink ${s.className}`} />
              {s.label}
            </span>
          ))}
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[2px] border border-ink bg-tangerine" />
            Oops
          </span>
        </span>
      </figcaption>

      <div ref={wrapRef} className="relative" onMouseLeave={() => setHover(null)}>
        {/* Peak guide */}
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 font-mono text-[11px] text-muted">
          <span className="h-px flex-1 border-t-2 border-dashed border-line" />
          <span>peak {fmt(peak)}</span>
        </div>

        <div
          key={animationKey}
          className="flex h-20 items-end gap-px pt-4 sm:h-24 lg:h-[clamp(56px,11vh,96px)]"
          role="listbox"
          aria-label="Steps by context size. Click a bar to jump to that step."
        >
          {steps.map((s, i) => {
            const t = s.tokens
            const heightPct = t && peak ? Math.max((t.total / peak) * 100, 1.5) : 0
            const active = i === current
            return (
              <button
                key={s.idx}
                type="button"
                role="option"
                aria-selected={active}
                aria-label={`Step ${s.idx}, ${s.label}${t ? `, ${fmt(t.total)} tokens` : ''}${s.oops ? `, ${s.oops.message}` : ''}`}
                tabIndex={-1}
                onClick={() => onSeek(i)}
                onMouseEnter={(e) => {
                  const box = wrapRef.current!.getBoundingClientRect()
                  const r = e.currentTarget.getBoundingClientRect()
                  setHover({ i, x: r.left - box.left + r.width / 2 })
                }}
                className={`group relative flex h-full min-w-0 flex-1 flex-col justify-end rounded-t-[2px] outline-none transition-opacity ${
                  active ? 'bg-tangerine/15 opacity-100' : 'opacity-60 hover:bg-ink/[0.05] hover:opacity-100'
                }`}
              >
                {t ? (
                  <motion.span
                    className="flex w-full flex-col-reverse overflow-hidden rounded-t-[2px]"
                    style={{ height: `${heightPct}%`, originY: 1 }}
                    initial={reduce ? false : { scaleY: 0 }}
                    animate={{ scaleY: 1 }}
                    transition={{ type: 'spring', stiffness: 260, damping: 30, delay: i * stagger }}
                  >
                    {SEGMENTS.map((seg) => (
                      <span
                        key={seg.key}
                        className={s.oops ? (seg.key === 'cacheRead' ? 'bg-tangerine/55' : 'bg-tangerine') : seg.className}
                        style={{ height: `${(t[seg.key] / t.total) * 100}%` }}
                      />
                    ))}
                  </motion.span>
                ) : (
                  <span className={`h-[3px] w-full ${s.oops ? 'bg-tangerine' : 'bg-line'}`} />
                )}
              </button>
            )
          })}
        </div>

        {/* Flag lane: one tick per oops, plus the playhead. */}
        <div className="relative mt-1.5 flex h-2 gap-px">
          {steps.map((s, i) => (
            <span key={s.idx} className="relative min-w-0 flex-1">
              {s.oops && <span className="absolute inset-x-0 top-0 h-2 rounded-[1px] bg-tangerine" />}
              {i === current && !s.oops && <span className="absolute inset-x-0 top-0 h-2 rounded-[1px] bg-ink" />}
            </span>
          ))}
        </div>

        <AnimatePresence>
          {hovered && hover && (
            <motion.div
              key="tip"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0, x: Math.min(Math.max(hover.x - 120, 0), Math.max(wrapWidth - 240, 0)) }}
              exit={{ opacity: 0 }}
              transition={{ type: 'spring', stiffness: 500, damping: 40 }}
              className="pointer-events-none absolute -top-2 left-0 z-10 w-60 -translate-y-full rounded-lg border-2 border-ink bg-card p-3 text-xs shadow-[3px_3px_0_#18181b]"
            >
              <div className="flex justify-between gap-2 font-semibold">
                <span className="truncate">{hovered.label}</span>
                <span className="shrink-0 font-mono text-muted">#{hovered.idx}</span>
              </div>
              {hovered.tokens ? (
                <dl className="mt-2 space-y-1 font-mono">
                  {SEGMENTS.map((seg) => (
                    <div key={seg.key} className="flex items-center justify-between gap-3 text-muted">
                      <dt className="flex items-center gap-1.5">
                        <span className={`h-2 w-2 rounded-[2px] border border-ink ${seg.className}`} />
                        {seg.label}
                      </dt>
                      <dd className="tabular-nums">{fmt(hovered.tokens![seg.key])}</dd>
                    </div>
                  ))}
                  <div className="flex justify-between border-t-2 border-ink pt-1 font-semibold">
                    <dt>Context</dt>
                    <dd className="tabular-nums">{fmt(hovered.tokens.total)}</dd>
                  </div>
                </dl>
              ) : (
                <p className="mt-1 text-muted">No API call on this step</p>
              )}
              {hovered.oops && <p className="mt-2 font-semibold text-tangerine">{hovered.oops.message}</p>}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </figure>
  )
}
