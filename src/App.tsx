import { MotionConfig } from 'framer-motion'
import { ClipboardPaste, Eye, EyeOff, FileUp, Play, ReceiptText, Volume2, VolumeX } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ContextChart } from './components/ContextChart'
import { EmptyState } from './components/EmptyState'
import { ErrorBanner } from './components/ErrorBanner'
import { PasteModal } from './components/PasteModal'
import { FlagsPanel } from './components/FlagsPanel'
import { OffendersPanel } from './components/OffendersPanel'
import { Finale } from './components/receipt/Finale'
import { AgentRoom } from './components/room/AgentRoom'
import { StepCard } from './components/StepCard'
import { Transport } from './components/Transport'
import { usePlayback } from './hooks/usePlayback'
import { anonymizeTrace } from './lib/anonymize'
import { contextAt } from './lib/context'
import { DEMO_FILENAME, demoTraceJsonl } from './lib/demoTrace'
import { duration, fmt, pct } from './lib/format'
import { isToolStep, MAX_TRACE_BYTES, parseTraceText, type TraceSession } from './parsers'
import { sfx } from './lib/sfx'

interface Loaded {
  trace: TraceSession
  /** The original JSONL, for "Copy current JSONL". */
  text: string
  filename: string
  loadedAt: number
}

type View = '#demo' | '#session'
type FinaleState = 'off' | 'walking' | 'open'

/** How long the agent takes to walk to the front before the receipt appears. */
const WALK_TO_FRONT_MS = 1000

/** Enter a view in browser history, so Back returns to the home screen. */
function enterView(view: View) {
  if (location.hash === view) return
  // Already in a session: swap it rather than stacking entries.
  if (location.hash) history.replaceState({ view }, '', view)
  else history.pushState({ view }, '', view)
}

export default function App() {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<{ title: string; reason: string } | null>(null)
  /** After a load, point at Play until the user plays or moves through the steps. */
  const [playHint, setPlayHint] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [toolOnly, setToolOnly] = useState(false)
  const [finale, setFinale] = useState<FinaleState>('off')
  const [dragging, setDragging] = useState(false)
  const [soundOn, setSoundOn] = useState(false) // muted by default
  const [blur, setBlur] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  /** The last opened file, so Forward after Back can restore #session. */
  const lastFile = useRef<{ text: string; name: string } | null>(null)
  const finaleTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  // What the page shows: the trace as parsed, or with file paths swapped for placeholders.
  const trace = useMemo(() => (loaded ? (blur ? anonymizeTrace(loaded.trace) : loaded.trace) : null), [loaded, blur])
  const filename = loaded ? (blur && loaded.filename !== DEMO_FILENAME ? 'session.jsonl' : loaded.filename) : ''
  const allSteps = useMemo(() => trace?.steps ?? [], [trace])
  const steps = useMemo(() => (toolOnly ? allSteps.filter((s) => isToolStep(s) || s.oops) : allSteps), [allSteps, toolOnly])
  const flags = useMemo(() => allSteps.filter((s) => s.oops), [allSteps])
  const context = useMemo(() => contextAt(allSteps), [allSteps])

  const startFinale = useCallback(() => {
    clearTimeout(finaleTimer.current)
    setFinale('walking')
    finaleTimer.current = setTimeout(() => setFinale('open'), WALK_TO_FRONT_MS)
  }, [])
  const closeFinale = useCallback(() => {
    clearTimeout(finaleTimer.current)
    setFinale('off')
  }, [])

  const { index, setIndex, setIndexForNewLength, playing, setPlaying, toggle, speed, setSpeed } = usePlayback(steps.length, startFinale)
  useEffect(() => {
    if (playing || index > 0) setPlayHint(false)
  }, [playing, index])
  const step = steps[index]

  // Sound effects for the step on screen.
  // Keyed on position, so re-renders (blur toggled, sound switched on) don't replay a sound.
  const stepRef = useRef(step)
  stepRef.current = step
  const stepKey = step ? `${loaded?.loadedAt}-${step.idx}` : null
  const lastSound = useRef<string | null>(null)
  useEffect(() => {
    const st = stepRef.current
    if (!soundOn || !st || !stepKey || lastSound.current === stepKey) return
    lastSound.current = stepKey
    if (st.oops?.type === 'WASTED_READ' || st.oops?.type === 'CONTEXT_BLOAT') sfx.boing()
    else if (st.oops?.type === 'FAILED_RUN' || st.oops?.type === 'THRASH_LOOP') sfx.bonk()
    else if (st.kind === 'tool_use' && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(st.tool ?? '')) sfx.click()
  }, [stepKey, soundOn])

  const toggleSound = () => {
    if (!soundOn) {
      sfx.unlock()
      sfx.click()
      lastSound.current = stepKey // don't also play the current step's sound
    }
    setSoundOn(!soundOn)
  }

  // Direction of the last move, for the card's slide.
  const prevIndex = useRef(index)
  const direction = index >= prevIndex.current ? 1 : -1
  useEffect(() => {
    prevIndex.current = index
  }, [index])

  /** Validate and load a trace. On failure, nothing changes on screen and the reason is returned. */
  const load = useCallback(
    (text: string, filename: string, view: View | null): string | null => {
      const check = parseTraceText(text)
      if (!check.ok) return check.reason
      const trace = check.session
      setError(null)
      setPlaying(false)
      closeFinale()
      setToolOnly(false)
      setIndexForNewLength(0)
      setLoaded({ trace, text, filename, loadedAt: Date.now() })
      setPlayHint(true)
      if (view) enterView(view)
      return null
    },
    [setIndexForNewLength, setPlaying, closeFinale],
  )

  const openFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return
      const fail = (reason: string) => setError({ title: `Couldn’t load ${file.name}`, reason })
      if (file.size > MAX_TRACE_BYTES) return fail(`It’s ${Math.round(file.size / 1024 / 1024)} MB, which is too big for one session log.`)
      try {
        const text = await file.text()
        const err = load(text, file.name, '#session')
        if (err) fail(err)
        else lastFile.current = { text, name: file.name }
      } catch {
        fail('The browser couldn’t read that file. Check that it isn’t open in another program, then try again.')
      }
    },
    [load],
  )

  const loadDemo = useCallback(() => {
    load(demoTraceJsonl(), DEMO_FILENAME, '#demo')
  }, [load])

  /** Pasted text goes through the same validator as files. Returns an error for the modal to show. */
  const loadPasted = (text: string): string | null => {
    // Reloading the session's own JSONL unchanged keeps its name.
    const name = loaded && text === loaded.text ? loaded.filename : 'pasted.jsonl'
    const err = load(text, name, loaded?.filename === DEMO_FILENAME && name === DEMO_FILENAME ? '#demo' : '#session')
    if (!err) lastFile.current = { text, name }
    return err
  }
  const openPaste = () => {
    setError(null)
    setPasteOpen(true)
  }

  const goHome = () => {
    if (history.state?.view) history.back() // the popstate handler resets the view
    else {
      history.replaceState(null, '', location.pathname + location.search)
      setLoaded(null)
      closeFinale()
    }
  }

  // `tracey --open` serves the chosen session at /__tracey/session and opens #cli.
  const loadFromCli = useCallback(async () => {
    const fail = (reason: string) => {
      history.replaceState(null, '', location.pathname + location.search)
      setError({ title: 'Couldn’t load the session from the tracey CLI', reason })
    }
    try {
      const res = await fetch('/__tracey/session', { cache: 'no-store' })
      if (!res.ok) return fail(`The local server answered ${res.status}. Run \`tracey --open\` again.`)
      const name = decodeURIComponent(res.headers.get('x-tracey-filename') ?? 'session.jsonl')
      const text = await res.text()
      const err = load(text, name, null)
      if (err) return fail(err)
      lastFile.current = { text, name }
      history.replaceState({ view: '#session' }, '', '#session')
    } catch {
      fail('This page wasn’t opened by \`tracey --open\`, or that server has stopped.')
    }
  }, [load])

  // Back / Forward, plus deep links to #demo and #cli.
  useEffect(() => {
    const sync = () => {
      setPlaying(false)
      closeFinale()
      if (location.hash === '#cli') void loadFromCli()
      else if (location.hash === '#demo') load(demoTraceJsonl(), DEMO_FILENAME, null)
      else if (location.hash === '#session' && lastFile.current) load(lastFile.current.text, lastFile.current.name, null)
      else {
        if (location.hash) history.replaceState(null, '', location.pathname + location.search)
        setLoaded(null)
      }
    }
    if (location.hash) sync()
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [load, loadFromCli, setPlaying, closeFinale])

  const jumpToStep = useCallback(
    (stepIdx: number) => {
      setPlaying(false)
      const i = steps.findIndex((s) => s.idx === stepIdx)
      if (i !== -1) return setIndex(i)
      // The step is hidden by "tool steps only" (e.g. a prompt offender): show everything, then jump.
      const j = allSteps.findIndex((s) => s.idx === stepIdx)
      if (j === -1) return
      setToolOnly(false)
      setIndexForNewLength(j)
    },
    [steps, allSteps, setIndex, setIndexForNewLength, setPlaying],
  )

  const nextOops = useCallback(() => {
    if (!steps.length) return
    for (let k = 1; k <= steps.length; k++) {
      const i = (index + k) % steps.length
      if (steps[i].oops) {
        setPlaying(false)
        setIndex(i)
        return
      }
    }
  }, [steps, index, setIndex, setPlaying])

  const changeFilter = (value: boolean) => {
    // Stay on the current step, or the next one the new view still shows.
    const keep = step?.idx ?? 1
    const next = value ? allSteps.filter((s) => isToolStep(s) || s.oops) : allSteps
    setToolOnly(value)
    const i = next.findIndex((s) => s.idx >= keep)
    setIndexForNewLength(i === -1 ? next.length - 1 : i)
  }

  const seek = (i: number) => {
    setPlaying(false)
    if (finale !== 'off') closeFinale()
    setIndex(i)
  }

  const togglePlay = () => {
    if (finale !== 'off') closeFinale()
    toggle()
  }

  // Keyboard shortcuts.
  useEffect(() => {
    if (!loaded || finale === 'open' || pasteOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement
      if (t.isContentEditable || t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'text')) return
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        seek(index + 1)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        seek(index - 1)
      } else if (e.key === ' ') {
        e.preventDefault() // also stops a focused button or checkbox from activating
        togglePlay()
      } else if (e.key === 'o' || e.key === 'O') {
        nextOops()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Drag and drop anywhere on the page.
  useEffect(() => {
    let depth = 0
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth++
      setDragging(true)
    }
    const leave = () => {
      depth = Math.max(depth - 1, 0)
      if (!depth) setDragging(false)
    }
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault()
    const drop = (e: DragEvent) => {
      e.preventDefault()
      depth = 0
      setDragging(false)
      openFile(e.dataTransfer?.files[0])
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [openFile])

  const s = trace?.summary

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={`mx-auto min-h-screen px-4 sm:px-6 ${
          loaded ? 'max-w-[92rem] pb-8 lg:flex lg:h-screen lg:min-h-0 lg:flex-col lg:overflow-hidden lg:pb-4' : 'max-w-6xl pb-16'
        }`}
      >
        <header className={`flex shrink-0 items-center justify-between gap-4 ${loaded ? 'py-4 lg:py-3' : 'py-5'}`}>
          <button type="button" onClick={goHome} className="text-[28px] font-bold leading-none tracking-[-0.045em]" aria-label="Tracey, home">
            Tracey
          </button>
          <nav className="flex items-center gap-1.5 sm:gap-2.5">
            {loaded && (
              <button
                type="button"
                onClick={() => setBlur(!blur)}
                aria-pressed={blur}
                title={blur ? 'Show real filenames' : 'Swap filenames for placeholders before you screenshot'}
                className={`btn !py-1.5 ${blur ? 'bg-ink text-paper' : 'bg-card'}`}
              >
                {blur ? <EyeOff size={15} /> : <Eye size={15} />}
                <span className="hidden md:inline">{blur ? 'Filenames blurred' : 'Blur filenames'}</span>
              </button>
            )}
            {loaded && (
              <>
              <button type="button" onClick={startFinale} className="btn bg-tangerine !py-1.5">
                <ReceiptText size={15} />
                <span className="hidden sm:inline">Session receipt</span>
              </button>
              {loaded.filename !== DEMO_FILENAME && (
                <button type="button" onClick={loadDemo} className="btn bg-card !py-1.5">
                  <Play size={13} fill="currentColor" />
                  <span className="hidden sm:inline">Demo</span>
                </button>
              )}
              <button type="button" onClick={openPaste} className="btn bg-card !py-1.5" title="Paste JSONL, or copy the current trace">
                <ClipboardPaste size={15} />
                <span className="hidden lg:inline">Paste JSONL</span>
              </button>
              <button type="button" onClick={() => fileRef.current?.click()} className="btn bg-ink text-paper !py-1.5">
                <FileUp size={15} />
                <span className="hidden sm:inline">Open file</span>
              </button>
              </>
            )}
            <button
              type="button"
              onClick={toggleSound}
              aria-pressed={soundOn}
              aria-label={soundOn ? 'Mute sound effects' : 'Turn on sound effects'}
              title={soundOn ? 'Sound on' : 'Sound off'}
              className={`btn !px-2 !py-1.5 ${soundOn ? 'bg-emerald' : 'bg-card'}`}
            >
              {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </button>
          </nav>
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              openFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </header>

        <ErrorBanner error={error} onDismiss={() => setError(null)} onPaste={openPaste} />

        {!loaded || !trace || !s || !step ? (
          <EmptyState dragging={dragging} onOpen={() => fileRef.current?.click()} onDemo={loadDemo} onPaste={openPaste} />
        ) : (
          // Desktop: one screen, no page scroll. Stage, transport and chart on the left; the step
          // card and context offenders in an independently scrolling sidebar on the right.
          // Mobile: everything stacks.
          <main className="space-y-5 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-5 lg:space-y-0">
           <div className="flex min-w-0 flex-col gap-4 lg:min-h-0 lg:gap-3 lg:overflow-y-auto lg:pb-1 lg:pr-1">
            <section className="flex flex-wrap items-baseline gap-x-6 gap-y-1.5">
              <h1 className="min-w-0 max-w-full truncate text-xl font-bold tracking-tight" title={filename}>
                {filename}
              </h1>
              <dl className="flex flex-wrap gap-x-6 gap-y-1.5 text-[13px]">
                <Stat label="steps" value={fmt(s.steps)} />
                <Stat label="peak context" value={fmt(s.peakTokens)} />
                <Stat label="from cache" value={pct(s.cacheHitRatio)} />
                <Stat label="oops" value={fmt(flags.length)} flagged={flags.length > 0} />
                <Stat label="ran for" value={duration(s.durationMs)} />
              </dl>
              {trace.skippedLines > 0 && (
                <span className="text-[13px] text-muted" title="Lines that weren’t valid JSON were left out">
                  {trace.skippedLines.toLocaleString('en-US')} unreadable {trace.skippedLines === 1 ? 'line' : 'lines'} skipped
                </span>
              )}
              {dragging && <span className="text-sm font-semibold text-tangerine">Drop to replace this session</span>}
            </section>

            <AgentRoom
              step={step}
              context={context[step.idx - 1]}
              peak={s.peakTokens}
              speed={playing ? speed : 1}
              presenting={finale !== 'off'}
              className="shrink-0 lg:!h-[clamp(210px,44vh,460px)]"
            />

            <Transport
              index={index}
              length={steps.length}
              currentIdx={step.idx}
              totalSteps={allSteps.length}
              playing={playing}
              speed={speed}
              toolOnly={toolOnly}
              hasOops={flags.length > 0}
              onSeek={seek}
              onToggle={togglePlay}
              onSpeed={setSpeed}
              onNextOops={nextOops}
              onToolOnly={changeFilter}
              hint={playHint}
            />

            <ContextChart steps={steps} peak={s.peakTokens} current={index} onSeek={seek} animationKey={`${loaded.loadedAt}-${toolOnly}`} />

           </div>

            <aside className="min-w-0 space-y-4 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pb-1 lg:pr-1" aria-label="Current step and context">
              <StepCard step={step} total={allSteps.length} startTs={allSteps[0]?.timestamp} direction={direction} />
              <OffendersPanel offenders={trace.offenders} currentIdx={step.idx} onJump={jumpToStep} />
              <FlagsPanel flags={flags} currentIdx={step.idx} onJump={jumpToStep} />
            </aside>
          </main>
        )}
      </div>

      <PasteModal
        open={pasteOpen}
        onClose={() => setPasteOpen(false)}
        onLoad={loadPasted}
        currentText={loaded?.text ?? null}
        currentName={loaded?.filename ?? null}
        blurOn={blur}
      />

      {trace && (
        <Finale open={finale === 'open'} onClose={closeFinale} trace={trace} filename={filename} soundOn={soundOn} blur={blur} onBlur={setBlur} />
      )}
    </MotionConfig>
  )
}

function Stat({ label, value, flagged }: { label: string; value: string; flagged?: boolean }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="order-2 text-muted">{label}</dt>
      <dd className={`font-mono text-[15px] font-semibold tabular-nums ${flagged ? 'rounded bg-tangerine px-1' : ''}`}>{value}</dd>
    </div>
  )
}
