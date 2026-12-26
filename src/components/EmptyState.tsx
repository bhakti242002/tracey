import { Check, ClipboardPaste, Copy, FileUp, FolderOpen, Play } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { copyText } from '../lib/clipboard'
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

      <div className="mt-7 grid gap-7 md:grid-cols-[minmax(0,1fr)_auto] md:items-end md:gap-10">
        <div>
          <h1 className="max-w-[18ch] text-[clamp(2rem,4.6vw,3.3rem)] font-bold leading-[1.02] tracking-[-0.035em]">
            Turn any Claude Code session into a live replay.
          </h1>
          <p className="mt-4 max-w-[52ch] text-base leading-relaxed text-muted">
            See which files, failed runs, and duplicate reads burned your tokens. Runs 100% in your browser; nothing is uploaded.
          </p>
        </div>

        <div className="flex flex-col gap-4 md:w-[22rem]">
          <div className="flex flex-wrap gap-3">
            <button type="button" onClick={onDemo} className="btn bg-tangerine !px-5 !py-3 !text-base">
              <Play size={16} fill="currentColor" />
              Watch demo
            </button>
            <button type="button" onClick={onOpen} className="btn bg-ink text-paper !px-5 !py-3 !text-base">
              <FileUp size={18} />
              Open .jsonl
            </button>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-semibold">
            <button type="button" onClick={onOpenFolder} className="link-action">
              <FolderOpen size={16} />
              Open project folder
            </button>
            <button type="button" onClick={onPaste} className="link-action">
              <ClipboardPaste size={16} />
              Paste JSONL
            </button>
          </div>
          <CliCommand command="npx tracey-ai --open" caption="Watch your newest Claude Code session live (Node 20+)" />
        </div>
      </div>

      <p className="mt-10 border-t-2 border-dashed border-line pt-5 text-[13px] leading-relaxed text-muted">
        Sessions live in <code className="font-mono text-ink">~/.claude/projects/&lt;project&gt;/</code>. Drop one file anywhere on this page to replay
        that session, or drop the folder to compare every session in it.
      </p>
    </section>
  )
}

/** A terminal command to copy with one click. */
function CliCommand({ command, caption }: { command: string; caption: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    const ok = await copyText(command)
    setState(ok ? 'copied' : 'failed')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), 1600)
  }
  return (
    <div>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy the command ${command}`}
        className="group flex w-full items-center gap-3 rounded-[10px] border-2 border-ink bg-card px-3.5 py-2.5 text-left font-mono text-[13.5px] transition-colors hover:bg-paper"
      >
        <span className="select-none text-muted" aria-hidden>$</span>
        <span className="min-w-0 flex-1 truncate">{command}</span>
        <span className={`inline-flex shrink-0 items-center gap-1 font-sans text-xs font-semibold ${state === 'copied' ? 'text-emerald' : 'text-muted group-hover:text-ink'}`}>
          {state === 'copied' ? <Check size={14} /> : <Copy size={14} />}
          {state === 'copied' ? 'Copied!' : state === 'failed' ? 'Copy failed' : 'Copy'}
        </span>
      </button>
      <p className="mt-1.5 text-xs text-muted">{caption}</p>
      <span className="sr-only" aria-live="polite">{state === 'copied' ? 'Copied to clipboard' : ''}</span>
    </div>
  )
}
