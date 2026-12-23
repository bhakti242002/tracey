import { TriangleAlert } from 'lucide-react'
import type { TraceStep } from '../parsers'

interface Props {
  flags: TraceStep[]
  currentIdx: number
  onJump: (stepIdx: number) => void
}

const KEYS: [string, string][] = [
  ['Space', 'Play or pause'],
  ['← →', 'Previous or next step'],
  ['O', 'Next oops flag'],
]

export function FlagsPanel({ flags, currentIdx, onJump }: Props) {
  return (
    <div className="space-y-4">
      <section className="card p-4">
        <h2 className="flex items-center justify-between text-sm font-bold">
          Oops flags
          <span className={`rounded-full border-2 border-ink px-2 font-mono text-xs ${flags.length ? 'bg-tangerine' : 'bg-paper'}`}>{flags.length}</span>
        </h2>
        {flags.length ? (
          <ol className="mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-1">
            {flags.map((f) => (
              <li key={f.idx}>
                <button
                  type="button"
                  onClick={() => onJump(f.idx)}
                  className={`flex w-full items-start gap-2.5 rounded-lg border-2 px-2.5 py-2 text-left text-[13px] transition-colors ${
                    f.idx === currentIdx ? 'border-ink bg-tangerine/15' : 'border-transparent hover:border-line hover:bg-paper'
                  }`}
                >
                  <TriangleAlert size={14} className="mt-0.5 shrink-0 text-tangerine" strokeWidth={2.5} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{f.oops!.message}</span>
                    <span className="font-mono text-[11px] text-muted">Step {f.idx}{f.flags.length > 1 ? `, +${f.flags.length - 1} more` : ''}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-2 text-[13px] leading-relaxed text-muted">No failed runs, thrash loops, wasted reads or context bloat in this session.</p>
        )}
      </section>

      <section className="card p-4">
        <h2 className="text-sm font-bold">Keyboard</h2>
        <dl className="mt-3 space-y-2 text-[13px]">
          {KEYS.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-3">
              <dt className="text-muted">{v}</dt>
              <dd>
                <kbd className="rounded-md border-2 border-ink bg-paper px-2 py-0.5 font-mono text-[11px] font-semibold shadow-[1px_1px_0_#18181b]">{k}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  )
}
