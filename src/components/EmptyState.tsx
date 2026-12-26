import { ClipboardPaste, FileUp, FolderOpen, Play } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { contextAt } from '../lib/context'
import { demoTraceJsonl } from '../lib/demoTrace'
import { describe } from '../lib/describe'
import { parseTraceText, type TraceSession } from '../parsers'
import { AgentRoom } from './room/AgentRoom'

interface Props {
  dragging: boolean
  onOpen: () => void
  onOpenFolder: () => void
  onDemo: () => void
  onPaste: () => void
}

const LOOP_MS = 1700

export function EmptyState({ dragging, onOpen, onOpenFolder, onDemo, onPaste }: Props) {
  // The demo session plays silently on loop, so the agent is already at work when the page opens.
  const demo = useMemo(() => {
    const r = parseTraceText(demoTraceJsonl())
    if (!r.ok) throw new Error(r.reason) // the bundled demo always parses; the tests cover it
    return r.session as TraceSession
  }, [])
  const context = useMemo(() => contextAt(demo.steps), [demo])
  const [i, setI] = useState(0)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const t = setInterval(() => setI((n) => (n + 1) % demo.steps.length), LOOP_MS)
    return () => clearInterval(t)
  }, [demo])
  const step = demo.steps[i]

  return (
    <section>
      <div className="relative">
        <AgentRoom step={step} context={context[i]} peak={demo.summary.peakTokens} />
        {dragging && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center rounded-[14px] border-[3px] border-dashed border-tangerine bg-paper/85 text-lg font-bold">
            Drop to replay
          </div>
        )}
      </div>
      <p className="mt-3 truncate font-mono text-xs text-muted" aria-live="off">
        <span className="font-semibold text-ink">Demo {step.idx}/{demo.steps.length}</span> {describe(step)}
      </p>

      <div className="mt-7 grid gap-6 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
        <div>
          <h1 className="max-w-[18ch] text-[clamp(2rem,4.6vw,3.3rem)] font-bold leading-[1.02] tracking-[-0.035em]">
            Turn any Claude Code session into a live replay.
          </h1>
          <p className="mt-4 max-w-[56ch] text-base leading-relaxed text-muted">
            Open or paste a local <span className="font-mono text-ink">.jsonl</span> session, or watch the demo. It all runs in your browser; nothing is
            uploaded.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={onOpen} className="btn bg-ink text-paper !px-5 !py-3 !text-base">
            <FileUp size={18} />
            Open .jsonl
          </button>
          <button type="button" onClick={onDemo} className="btn bg-tangerine !px-5 !py-3 !text-base">
            <Play size={16} fill="currentColor" />
            Watch demo
          </button>
          <button type="button" onClick={onOpenFolder} className="btn bg-card !px-5 !py-3 !text-base">
            <FolderOpen size={17} />
            Open project folder
          </button>
          <button type="button" onClick={onPaste} className="btn bg-card !px-5 !py-3 !text-base">
            <ClipboardPaste size={17} />
            Paste JSONL
          </button>
        </div>
      </div>

      <p className="mt-10 border-t-2 border-dashed border-line pt-5 text-[13px] leading-relaxed text-muted">
        Session files live in <code className="font-mono text-ink">~/.claude/projects/&lt;project&gt;/</code>. Drop one anywhere on this page to replay it,
        or drop several (or the whole folder) to see which files, commands and errors keep burning tokens across sessions.
      </p>
    </section>
  )
}
