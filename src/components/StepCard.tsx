import { AnimatePresence, motion } from 'framer-motion'
import {
  Brain,
  ChevronRight,
  CornerDownRight,
  FilePen,
  FileText,
  FolderSearch,
  Globe,
  MessageSquare,
  Search,
  Sparkles,
  SquareTerminal,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { useState } from 'react'
import { describe } from '../lib/describe'
import { fmt, offset } from '../lib/format'
import { FLAG_LABEL } from '../lib/flags'
import type { TraceStep } from '../parsers'

const TOOL_ICONS: Record<string, LucideIcon> = {
  Bash: SquareTerminal,
  PowerShell: SquareTerminal,
  Read: FileText,
  Edit: FilePen,
  Write: FilePen,
  MultiEdit: FilePen,
  Grep: Search,
  Glob: FolderSearch,
  WebFetch: Globe,
  WebSearch: Globe,
}

function iconFor(step: TraceStep): LucideIcon {
  if (step.kind === 'prompt') return MessageSquare
  if (step.kind === 'reply') return Sparkles
  if (step.kind === 'thinking') return Brain
  if (step.kind === 'tool_result') return step.oops ? TriangleAlert : CornerDownRight
  return TOOL_ICONS[step.tool ?? ''] ?? Wrench
}

const KIND_TEXT: Record<TraceStep['kind'], string> = {
  prompt: 'Prompt',
  reply: 'Reply',
  thinking: 'Thinking',
  tool_use: 'Tool call',
  tool_result: 'Tool result',
}

interface Props {
  step: TraceStep
  total: number
  startTs?: string
  /** +1 when moving forward through the timeline, -1 when moving back. */
  direction: number
}

export function StepCard({ step, total, startTs, direction }: Props) {
  // Lives outside the keyed card, so the choice sticks while scrubbing.
  const [showRaw, setShowRaw] = useState(false)
  const Icon = iconFor(step)
  const when = offset(step.timestamp, startTs)

  return (
    <div className="relative">
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <motion.article
          key={step.idx}
          custom={direction}
          variants={{
            enter: (d: number) => ({ opacity: 0, x: d * 32, rotate: d * 0.6 }),
            center: { opacity: 1, x: 0, rotate: 0 },
            exit: (d: number) => ({ opacity: 0, x: d * -32, rotate: d * -0.6 }),
          }}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ type: 'spring', stiffness: 420, damping: 34, mass: 0.8 }}
          className={`card ${step.oops ? 'oops-glow' : ''}`}
          aria-live="polite"
        >
          <header className="flex flex-wrap items-center gap-3 border-b-2 border-ink px-5 py-3.5">
            <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border-2 border-ink ${step.oops ? 'bg-tangerine' : 'bg-paper'}`}>
              <Icon size={17} strokeWidth={2.2} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-base font-bold">{step.label}</h2>
              <p className="text-xs text-muted">
                {KIND_TEXT[step.kind]}, step <span className="font-mono">{step.idx}</span> of <span className="font-mono">{total}</span>
                {when && <span className="font-mono"> at {when}</span>}
              </p>
            </div>
            {step.flags.map((f) => (
              <span key={f.type} title={f.message} className="flex items-center gap-1.5 rounded-full border-2 border-ink bg-tangerine px-3 py-0.5 text-xs font-bold">
                <TriangleAlert size={13} aria-hidden />
                {FLAG_LABEL[f.type]}
              </span>
            ))}
          </header>

          <div className="px-5 py-4">
            <p className="max-w-[68ch] text-[17px] font-medium leading-snug">{describe(step)}</p>
            {step.flags.length > 0 && (
              <ul className="mt-2 space-y-0.5 text-[13px] text-muted">
                {step.flags.map((f) => <li key={f.type}><span className="font-semibold text-ink">{FLAG_LABEL[f.type]}:</span> {f.message}</li>)}
              </ul>
            )}
            <button
              type="button"
              onClick={() => setShowRaw((v) => !v)}
              aria-expanded={showRaw}
              className="mt-3 flex items-center gap-1 text-[13px] font-semibold text-muted hover:text-ink"
            >
              <ChevronRight size={15} className={`transition-transform ${showRaw ? 'rotate-90' : ''}`} />
              {showRaw ? 'Hide raw JSON' : 'Show raw JSON'}
            </button>
            <AnimatePresence initial={false}>
              {showRaw && (
                <motion.pre
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 38 }}
                  className="mt-3 max-h-[26rem] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-ink p-4 font-mono text-[12.5px] leading-relaxed text-[#e9e3d6]"
                >
                  {step.raw}
                </motion.pre>
              )}
            </AnimatePresence>
          </div>

          <footer className="border-t-2 border-dashed border-line px-5 py-3 font-mono text-xs text-muted">
            {step.tokens ? (
              <span className="flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
                <span className="font-semibold text-ink">{fmt(step.tokens.total)} tokens in context</span>
                {step.delta !== null && <span className="font-semibold text-ink">Δ {step.delta >= 0 ? '+' : '−'}{fmt(Math.abs(step.delta))}</span>}
                <span><i className="mr-1.5 inline-block h-2.5 w-2.5 rounded-[2px] border border-ink bg-cache-read align-[-1px]" />{fmt(step.tokens.cacheRead)} cache read</span>
                <span><i className="mr-1.5 inline-block h-2.5 w-2.5 rounded-[2px] border border-ink bg-cache-write align-[-1px]" />{fmt(step.tokens.cacheWrite)} cache write</span>
                <span><i className="mr-1.5 inline-block h-2.5 w-2.5 rounded-[2px] border border-ink bg-fresh align-[-1px]" />{fmt(step.tokens.input)} fresh</span>
              </span>
            ) : (
              <span className="font-sans">
                {step.attributed > 0
                  ? <>Added <span className="font-mono font-semibold text-ink">+{fmt(step.attributed)}</span> tokens to context on the next call</>
                  : step.kind === 'tool_result' ? 'Returned to the model on the next call' : 'No API call on this step'}
              </span>
            )}
          </footer>
        </motion.article>
      </AnimatePresence>
    </div>
  )
}
