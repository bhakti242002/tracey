import type { ContextOffender } from '../parsers'
import { fmt, pct } from '../lib/format'

interface Props {
  offenders: ContextOffender[]
  currentIdx: number
  onJump: (stepIdx: number) => void
}

/** "Who ate my context?": the three tool results (or prompts) that added the most tokens. */
export function OffendersPanel({ offenders, currentIdx, onJump }: Props) {
  const max = offenders[0]?.tokens || 1
  return (
    <section className="card p-4" aria-labelledby="offenders-title">
      <h2 id="offenders-title" className="text-sm font-bold">Who ate my context?</h2>
      <p className="mt-0.5 text-[12px] text-muted">Biggest additions to context, measured from the next API call</p>
      {offenders.length ? (
        <ol className="mt-3 space-y-1.5">
          {offenders.map((o, i) => (
            <li key={o.stepIdx}>
              <button
                type="button"
                onClick={() => onJump(o.stepIdx)}
                className={`w-full rounded-lg border-2 px-2.5 py-2 text-left text-[13px] transition-colors ${
                  o.stepIdx === currentIdx ? 'border-ink bg-tangerine/15' : 'border-transparent hover:border-line hover:bg-paper'
                }`}
              >
                <span className="flex items-baseline gap-2">
                  <span className="font-mono text-[11px] text-muted">{i + 1}.</span>
                  <span className="min-w-0 flex-1 truncate font-medium" title={o.label}>{o.label}</span>
                  <span className="font-mono text-[12px] font-semibold tabular-nums">+{fmt(o.tokens)}</span>
                </span>
                <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
                  <span className="block h-full rounded-full bg-tangerine" style={{ width: `${(o.tokens / max) * 100}%` }} />
                </span>
                <span className="mt-1 block font-mono text-[11px] text-muted">
                  Step {o.stepIdx}, {pct(o.shareOfPeak)} of peak
                </span>
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-2 text-[13px] leading-relaxed text-muted">No tool output added measurable context.</p>
      )}
    </section>
  )
}
