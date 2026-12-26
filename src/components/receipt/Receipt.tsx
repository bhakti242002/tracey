import { estimateCost, PRESETS, usd, type PresetId } from '../../lib/cost'
import { compact, duration, fmt, pct } from '../../lib/format'
import type { TraceSession } from '../../parsers'
import { roast } from '../../lib/roast'

interface Line {
  label: string
  value: string
  flagged?: boolean
}

export function receiptLines(trace: TraceSession): Line[] {
  const s = trace.summary
  return [
    { label: 'Steps', value: fmt(s.steps) },
    { label: 'Tool calls', value: fmt(s.toolCalls) },
    { label: 'API calls', value: fmt(s.apiCalls) },
    { label: 'Peak context', value: `${fmt(s.peakTokens)} tok` },
    { label: 'Cache hit', value: pct(s.cacheHitRatio) },
    { label: 'Failed runs', value: fmt(s.failedRuns), flagged: s.failedRuns > 0 },
    { label: 'Thrash loops', value: fmt(s.thrashLoops), flagged: s.thrashLoops > 0 },
    { label: 'Wasted reads', value: fmt(s.wastedReads), flagged: s.wastedReads > 0 },
    { label: 'Context bloat', value: fmt(s.contextBloats), flagged: s.contextBloats > 0 },
  ]
}

/** The top context offenders, printed as receipt lines. */
export function offenderLines(trace: TraceSession, maxLabel = 22): Line[] {
  return trace.offenders.map((o, i) => ({
    label: `${i + 1}. ${o.label.length > maxLabel ? o.label.slice(0, maxLabel - 1) + '…' : o.label}`,
    value: `+${compact(o.tokens)}`,
  }))
}

export const PRICE_NOTE = '(est. API list price)'

function costLines(trace: TraceSession, preset: PresetId): Line[] {
  const c = estimateCost(trace, preset)
  return [
    { label: c.savedByCache >= 0 ? 'Saved by caching' : 'Extra for caching', value: usd(Math.abs(c.savedByCache)) },
    { label: 'Wasted on oops', value: usd(c.wasted), flagged: c.wasted > 0 },
  ]
}

export function receiptText(trace: TraceSession, filename: string, preset: PresetId): string {
  const s = trace.summary
  const c = estimateCost(trace, preset)
  const v = roast(s)
  const w = 38
  const row = (k: string, val: string) => `${k} ${'.'.repeat(Math.max(w - k.length - val.length - 2, 1))} ${val}`
  return [
    'Tracey: session receipt',
    filename,
    ...(s.model ? [`Logged: ${s.model}`] : []),
    `Priced as: ${PRESETS[preset].label} rates`,
    `Duration: ${duration(s.durationMs)}`,
    '-'.repeat(w),
    ...receiptLines(trace).map((l) => row(l.label, l.value)),
    ...(trace.offenders.length
      ? ['-'.repeat(w), 'Who ate my context?', ...offenderLines(trace, 24).map((l) => row(l.label, l.value))]
      : []),
    '-'.repeat(w),
    row('Est. cost', usd(c.total)),
    PRICE_NOTE,
    ...costLines(trace, preset).map((l) => row(l.label, l.value)),
    row('Tokens processed', fmt(s.totalInput + s.totalCacheRead + s.totalCacheWrite)),
    '',
    `Verdict: ${v.title} (${v.note})`,
    'Parsed locally. Nothing was uploaded.',
  ].join('\n')
}

export function Receipt({ trace, filename, preset }: { trace: TraceSession; filename: string; preset: PresetId }) {
  const s = trace.summary
  const processed = s.totalInput + s.totalCacheRead + s.totalCacheWrite
  const tokenSteps = trace.steps.filter((x) => x.tokens)
  const cost = estimateCost(trace, preset)
  const verdict = roast(s)

  return (
    <div className="receipt-paper relative w-[272px] px-5 pb-7 pt-6 font-mono text-[#26231f] sm:w-[316px] sm:px-6">
      <header className="text-center">
        <p className="font-sans text-2xl font-bold tracking-tight">Tracey</p>
        <p className="mt-0.5 text-[11px] text-[#6b6760]">Session receipt, itemised</p>
      </header>

      <div className="mt-3 space-y-0.5 text-[11px] text-[#6b6760]">
        <p className="truncate" title={filename}>{filename}</p>
        {s.model && <p className="truncate" title="The model named in the session log">Logged: {s.model}</p>}
        <p title="Set with the Price it as toggle above the receipt">Priced as: {PRESETS[preset].label} rates</p>
        <p>Ran for {duration(s.durationMs)}</p>
      </div>

      <Rule />
      <Lines lines={receiptLines(trace)} />
      {trace.offenders.length > 0 && (
        <>
          <Rule />
          <p className="mb-2 text-[12.5px] font-semibold">Who ate my context?</p>
          <Lines lines={offenderLines(trace)} />
        </>
      )}
      <Rule />

      <div className="flex items-baseline justify-between">
        <span className="text-[12.5px] font-semibold">Est. cost</span>
        <span className="text-2xl font-semibold tabular-nums">{usd(cost.total)}</span>
      </div>
      <p className="mb-2 text-right text-[10.5px] text-[#6b6760]">at {PRESETS[preset].label} rates {PRICE_NOTE}</p>
      <Lines lines={costLines(trace, preset)} />

      <Rule />
      <div className="flex items-baseline justify-between text-[12.5px]">
        <span>Tokens processed</span>
        <span className="font-semibold tabular-nums">{compact(processed)}</span>
      </div>

      {/* Roast verdict, stamped in ink, in its own space so it never covers a line */}
      <div
        className="ink-stamp pointer-events-none mx-auto mt-5 w-fit rotate-[-7deg] rounded-md border-[3px] border-tangerine px-2.5 py-1 text-center font-sans text-tangerine"
        role="img"
        aria-label={`Verdict: ${verdict.title}, ${verdict.note}`}
      >
        <p className="text-[16px] font-bold leading-tight tracking-wider">{verdict.title}</p>
        <p className="text-[10px] font-semibold leading-tight">{verdict.note}</p>
      </div>

      {/* The session's context curve, printed like a barcode */}
      <div className="mt-4 flex h-10 items-end gap-[1px]" aria-hidden>
        {tokenSteps.map((x) => (
          <span
            key={x.idx}
            className={`min-w-[1px] flex-1 ${x.oops ? 'bg-tangerine' : 'bg-[#26231f]'}`}
            style={{ height: `${Math.max((x.tokens!.total / (s.peakTokens || 1)) * 100, 4)}%` }}
          />
        ))}
      </div>
      <p className="mt-2 text-center text-[10px] text-[#6b6760]">Parsed locally. Nothing was uploaded.</p>
      <p className="mt-2 text-center text-[11px]">Thank you for watching</p>

    </div>
  )
}

function Rule() {
  return <div className="my-3 border-t-2 border-dashed border-[#26231f]/40" />
}

function Lines({ lines }: { lines: Line[] }) {
  return (
    <dl className="space-y-1 text-[12.5px]">
      {lines.map((l) => (
        <div key={l.label} className="flex items-baseline gap-2">
          <dt>{l.label}</dt>
          <span className="flex-1 -translate-y-[3px] border-b-2 border-dotted border-[#26231f]/35" />
          <dd className={`tabular-nums ${l.flagged ? 'font-semibold text-tangerine' : ''}`}>{l.value}</dd>
        </div>
      ))}
    </dl>
  )
}
