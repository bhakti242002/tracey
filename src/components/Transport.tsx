import { ChevronLeft, ChevronRight, Pause, Play, TriangleAlert } from 'lucide-react'
import { SPEEDS, type Speed } from '../hooks/usePlayback'

interface Props {
  index: number
  length: number
  currentIdx: number
  totalSteps: number
  playing: boolean
  speed: Speed
  toolOnly: boolean
  hasOops: boolean
  onSeek: (i: number) => void
  onToggle: () => void
  /** Draw attention to Play right after a trace loads. */
  hint?: boolean
  onSpeed: (s: Speed) => void
  onNextOops: () => void
  onToolOnly: (v: boolean) => void
}

export function Transport(p: Props) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
        <div className="flex items-center gap-2">
          <button type="button" className="btn bg-card !px-2" onClick={() => p.onSeek(p.index - 1)} disabled={p.index <= 0} aria-label="Previous step" title="Previous step (←)">
            <ChevronLeft size={18} strokeWidth={2.5} />
          </button>
          <span className="relative">
            <button
              type="button"
              onClick={p.onToggle}
              aria-label={p.playing ? 'Pause' : 'Play'}
              aria-describedby={p.hint ? 'play-hint' : undefined}
              title={p.playing ? 'Pause (Space)' : 'Play (Space)'}
              className={`btn bg-tangerine !px-4 ${p.hint ? 'play-hint' : ''}`}
            >
              {p.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
              {p.playing ? 'Pause' : 'Play'}
            </button>
            {p.hint && (
              <span
                id="play-hint"
                role="status"
                className="pointer-events-none absolute bottom-full left-0 z-20 mb-2.5 whitespace-nowrap rounded-md bg-ink px-2.5 py-1 text-xs font-semibold text-paper shadow-[2px_2px_0_rgba(24,24,27,0.25)] after:absolute after:left-6 after:top-full after:border-[5px] after:border-transparent after:border-t-ink after:content-['']"
              >
                Press Space or click Play to watch
              </span>
            )}
          </span>
          <button type="button" className="btn bg-card !px-2" onClick={() => p.onSeek(p.index + 1)} disabled={p.index >= p.length - 1} aria-label="Next step" title="Next step (→)">
            <ChevronRight size={18} strokeWidth={2.5} />
          </button>
        </div>

        <div className="flex overflow-hidden rounded-[10px] border-2 border-ink bg-card shadow-[2px_2px_0_#18181b]" role="radiogroup" aria-label="Playback speed">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={p.speed === s}
              onClick={() => p.onSpeed(s)}
              className={`border-ink px-3 py-1.5 font-mono text-xs font-semibold [&:not(:first-child)]:border-l-2 ${p.speed === s ? 'bg-ink text-paper' : 'hover:bg-paper'}`}
            >
              {s}x
            </button>
          ))}
        </div>

        <button type="button" onClick={p.onNextOops} disabled={!p.hasOops} title="Next oops flag (O)" className="btn bg-card">
          <TriangleAlert size={15} className="text-tangerine" strokeWidth={2.5} />
          Next oops
        </button>

        <label className="flex cursor-pointer select-none items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={p.toolOnly} onChange={(e) => p.onToolOnly(e.target.checked)} className="h-4 w-4 accent-ink" />
          Hide non-tool steps
        </label>

        <span className="ml-auto font-mono text-xs text-muted tabular-nums">
          <span className="text-base font-semibold text-ink">{p.currentIdx}</span> / {p.totalSteps}
          {p.length !== p.totalSteps && <span> ({p.index + 1} of {p.length} shown)</span>}
        </span>
      </div>

      <input
        type="range"
        className="scrubber w-full"
        min={0}
        max={Math.max(p.length - 1, 0)}
        value={p.index}
        onChange={(e) => p.onSeek(Number(e.target.value))}
        aria-label="Timeline position"
      />
    </div>
  )
}
