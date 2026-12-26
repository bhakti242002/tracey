import { MotionConfig } from 'framer-motion'
import { ClipboardPaste, Eye, EyeOff, FileUp, FolderOpen, Play, ReceiptText, Volume2, VolumeX } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ContextChart } from './components/ContextChart'
import { EmptyState } from './components/EmptyState'
import { ErrorBanner } from './components/ErrorBanner'
import { PasteModal } from './components/PasteModal'
import { ProjectSummary } from './components/ProjectSummary'
import { FlagsPanel } from './components/FlagsPanel'
import { OffendersPanel } from './components/OffendersPanel'
import { Finale } from './components/receipt/Finale'
import { AgentRoom } from './components/room/AgentRoom'
import { StepCard } from './components/StepCard'
import { Transport } from './components/Transport'
import { useLiveTail } from './hooks/useLiveTail'
import { usePlayback } from './hooks/usePlayback'
import { anonymizeTrace, makeScrubber } from './lib/anonymize'
import { filesFromDrop, filesFromFolderInput, type Picked } from './lib/collectFiles'
import { buildProject, isHiddenOrSystemFile, projectFromTexts, type ParseCache, type Project } from './lib/project'
import type { LiveStatus } from './lib/liveSync'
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
  /** Set when this session was opened from the project summary. */
  projectIndex?: number
}

type View = '#demo' | '#session' | '#project'
type Tab = 'project' | 'replay'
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
  /** Several sessions opened at once: the cross-session summary, with one session in the replay tab. */
  const [project, setProject] = useState<Project | null>(null)
  const [tab, setTab] = useState<Tab>('replay')
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null)
  /** Following a session or folder that `tracey --open` watches, over Server-Sent Events. */
  const [cliLive, setCliLive] = useState(false)
  const live = useLiveTail(cliLive)
  const liveCache = useRef<ParseCache>(new Map())
  /** Whether the live session has been put on screen yet (later updates keep the user's place). */
  const liveShown = useRef(false)
  const stopLive = useCallback(() => {
    setCliLive(false)
    liveShown.current = false
    liveCache.current.clear()
  }, [])
  const projectRef = useRef<Project | null>(null)
  projectRef.current = project
  const fileRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)
  useEffect(() => folderRef.current?.setAttribute('webkitdirectory', ''), [])
  /** The last opened file, so Forward after Back can restore #session. */
  const lastFile = useRef<{ text: string; name: string } | null>(null)
  const finaleTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  // What the page shows: the trace as parsed, or with file paths swapped for placeholders.
  // In a project, one redaction map covers every session, so placeholders match the summary table.
  const projectScrub = useMemo(() => (project ? makeScrubber(project.hints) : null), [project])
  const trace = useMemo(() => {
    if (!loaded) return null
    if (!blur) return loaded.trace
    return anonymizeTrace(loaded.trace, loaded.projectIndex !== undefined && projectScrub ? projectScrub : undefined)
  }, [loaded, blur, projectScrub])
  const filename = loaded
    ? blur && loaded.filename !== DEMO_FILENAME
      ? loaded.projectIndex !== undefined
        ? `Session ${loaded.projectIndex + 1}`
        : 'session.jsonl'
      : loaded.filename
    : ''
  const showProject = !!project && tab === 'project'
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

  const { index, setIndex, setIndexForNewLength, playing, setPlaying, toggle, speed, setSpeed } = usePlayback(steps.length, cliLive ? undefined : startFinale)
  useEffect(() => {
    if (playing || index > 0) setPlayHint(false)
  }, [playing, index])
  const step = steps[index]
  // Read by live updates: follow new steps only when the user is watching the last one.
  const followTail = useRef(false)
  followTail.current = !playing && finale === 'off' && index >= steps.length - 1
  const loadedRef = useRef(loaded)
  loadedRef.current = loaded
  const toolOnlyRef = useRef(toolOnly)
  toolOnlyRef.current = toolOnly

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

  /** Put an already-parsed trace on screen. */
  const show = useCallback(
    (trace: TraceSession, text: string, filename: string, view: View | null, projectIndex?: number) => {
      setError(null)
      setPlaying(false)
      closeFinale()
      setToolOnly(false)
      setIndexForNewLength(0)
      setLoaded({ trace, text, filename, loadedAt: Date.now(), projectIndex })
      setPlayHint(true)
      if (view) enterView(view)
    },
    [setIndexForNewLength, setPlaying, closeFinale],
  )

  /** Validate and load a trace. On failure, nothing changes on screen and the reason is returned. */
  const load = useCallback(
    (text: string, filename: string, view: View | null, projectIndex?: number): string | null => {
      const check = parseTraceText(text)
      if (!check.ok) return check.reason
      show(check.session, text, filename, view, projectIndex)
      return null
    },
    [show],
  )

  const openFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return
      const fail = (reason: string) => setError({ title: `Couldn’t load ${file.name}`, reason })
      if (file.size > MAX_TRACE_BYTES) return fail(`It’s ${Math.round(file.size / 1024 / 1024)} MB, which is too big for one session log.`)
      try {
        const text = await file.text()
        const err = load(text, file.name, '#session')
        if (err) return fail(err)
        lastFile.current = { text, name: file.name }
        stopLive()
        setProject(null)
        setTab('replay')
      } catch {
        fail('The browser couldn’t read that file. Check that it isn’t open in another program, then try again.')
      }
    },
    [load, stopLive],
  )

  const loadDemo = useCallback(() => {
    load(demoTraceJsonl(), DEMO_FILENAME, '#demo')
    stopLive()
    setProject(null)
    setTab('replay')
  }, [load, stopLive])

  /** One file replays; several (or a folder) build a project summary across sessions. */
  const openPicked = useCallback(
    async ({ files: picked, fromFolder, folderName }: Picked) => {
      // OS clutter (.DS_Store, Thumbs.db, dotfiles) is never a session: ignore it silently.
      const files = picked.filter((f) => !isHiddenOrSystemFile(f.name))
      if (!files.length) {
        if (fromFolder) setError({ title: 'No sessions in that folder', reason: 'It has no .jsonl files. Claude Code keeps sessions in ~/.claude/projects/<project>/.' })
        return
      }
      if (files.length === 1 && !fromFolder) return openFile(files[0])
      setError(null)
      setPlaying(false)
      closeFinale()
      let p: Project
      try {
        setBusy({ done: 0, total: files.length })
        p = await buildProject(files, folderName, (done, total) => setBusy({ done, total }))
      } finally {
        setBusy(null)
      }
      if (!p.sessions.length) {
        const first = p.skipped[0]
        return setError({
          title: 'None of those files are Claude Code sessions',
          reason: first ? `${p.skipped.length} ${p.skipped.length === 1 ? 'file wasn’t a session' : 'files weren’t sessions'}. First problem: ${first.name}: ${first.reason}` : 'No readable files.',
        })
      }
      // The newest session goes in the replay tab; the summary opens first.
      const newest = p.sessions.length - 1
      let text: string
      try {
        text = await p.sessions[newest].read()
      } catch {
        return setError({ title: `Couldn’t read ${p.sessions[newest].name}`, reason: 'The browser lost access to the file. Try opening it again.' })
      }
      stopLive()
      setProject(p)
      setTab('project')
      show(p.sessions[newest].trace, text, p.sessions[newest].name, null, newest)
      enterView('#project')
      window.scrollTo(0, 0)
    },
    [openFile, show, setPlaying, closeFinale, stopLive],
  )

  /** From the project summary: replay one session, optionally at a step. */
  const openProjectSession = async (i: number, stepIdx?: number) => {
    if (!project) return
    const ps = project.sessions[i]
    if (loaded?.projectIndex !== i) {
      let text: string
      try {
        text = await ps.read()
      } catch {
        return setError({ title: `Couldn’t read ${blur ? `Session ${i + 1}` : ps.name}`, reason: 'The browser lost access to the file. Open the folder again.' })
      }
      show(ps.trace, text, ps.name, null, i)
      if (stepIdx) setIndexForNewLength(stepIdx - 1)
    } else if (stepIdx) {
      jumpToStep(stepIdx)
    }
    setTab('replay')
    window.scrollTo(0, 0)
  }

  /** Pasted text goes through the same validator as files. Returns an error for the modal to show. */
  const loadPasted = (text: string): string | null => {
    // Reloading the session's own JSONL unchanged keeps its name.
    const name = loaded && text === loaded.text ? loaded.filename : 'pasted.jsonl'
    const reload = !!loaded && text === loaded.text
    if (reload && project) return load(text, name, null, loaded.projectIndex) // stay in the project
    const err = load(text, name, loaded?.filename === DEMO_FILENAME && name === DEMO_FILENAME ? '#demo' : '#session')
    if (!err) {
      lastFile.current = { text, name }
      stopLive()
      setProject(null)
      setTab('replay')
    }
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
      stopLive()
      setLoaded(null)
      setProject(null)
      closeFinale()
    }
  }

  /** Swap in a newer parse of the session on screen, keeping the user's place (or following the tail). */
  const refreshLive = useCallback(
    (trace: TraceSession, text: string, filename: string, projectIndex?: number) => {
      const follow = followTail.current
      setLoaded((prev) => (prev ? { ...prev, trace, text, filename, projectIndex } : prev))
      if (follow) {
        const n = toolOnlyRef.current ? trace.steps.filter((st) => isToolStep(st) || st.oops).length : trace.steps.length
        setIndexForNewLength(n - 1)
      }
    },
    [setIndexForNewLength],
  )

  // `tracey --open` watches a session file (or a folder) and streams new lines: re-parse on each batch.
  useEffect(() => {
    if (!cliLive || !live.data) return
    const { mode, root, files } = live.data
    if (mode === 'session') {
      const [name, text] = [...files][0] ?? [root, '']
      const r = parseTraceText(text)
      if (!r.ok) {
        if (!liveShown.current) setError({ title: `Waiting for ${name}`, reason: `${r.reason} Tracey will show it as soon as the agent writes to it.` })
        return
      }
      setError(null)
      if (!liveShown.current) {
        liveShown.current = true
        show(r.session, text, name, null)
        setProject(null)
        setTab('replay')
      } else refreshLive(r.session, text, name)
      return
    }
    const p = projectFromTexts([...files].map(([name, text]) => ({ name, text })), root, liveCache.current)
    if (!p.sessions.length) {
      if (!liveShown.current) setError({ title: `Waiting for sessions in ${root}`, reason: 'No Claude Code sessions in that folder yet. Tracey will show them as soon as one is written.' })
      return
    }
    setError(null)
    setProject(p)
    const cur = loadedRef.current
    const i = liveShown.current && cur?.projectIndex !== undefined ? p.sessions.findIndex((ps) => ps.name === cur.filename) : -1
    if (i === -1) {
      // First update, or the session on screen is gone: open the newest.
      const newest = p.sessions.length - 1
      if (!liveShown.current) setTab('project')
      liveShown.current = true
      show(p.sessions[newest].trace, files.get(p.sessions[newest].name) ?? '', p.sessions[newest].name, null, newest)
    } else if (p.sessions[i].trace !== cur!.trace || i !== cur!.projectIndex) {
      refreshLive(p.sessions[i].trace, files.get(p.sessions[i].name) ?? '', p.sessions[i].name, i)
    }
  }, [cliLive, live.data, show, refreshLive])

  // Opened without the tracey server (vite dev, a static host): say so and leave live mode.
  useEffect(() => {
    if (!cliLive || !live.error) return
    history.replaceState(null, '', location.pathname + location.search)
    setError({ title: 'Couldn’t connect to the tracey CLI', reason: live.error })
    stopLive()
  }, [cliLive, live.error, stopLive])

  // Back / Forward, plus deep links to #demo and #cli.
  useEffect(() => {
    const sync = () => {
      setPlaying(false)
      closeFinale()
      if (location.hash === '#cli') {
        if (!liveShown.current) setCliLive(true)
        return
      }
      stopLive()
      if (location.hash === '#demo') load(demoTraceJsonl(), DEMO_FILENAME, null)
      else if (location.hash === '#project' && projectRef.current) setTab('project')
      else if (location.hash === '#session' && lastFile.current) {
        load(lastFile.current.text, lastFile.current.name, null)
        setProject(null)
      } else {
        if (location.hash) history.replaceState(null, '', location.pathname + location.search)
        setLoaded(null)
        setProject(null)
      }
    }
    if (location.hash) sync()
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [load, setPlaying, closeFinale, stopLive])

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
    if (!loaded || finale === 'open' || pasteOpen || showProject || busy) return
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
      if (e.dataTransfer) void filesFromDrop(e.dataTransfer).then(openPicked)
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
  }, [openPicked])

  const s = trace?.summary
  const replayLayout = !!loaded && !busy && !showProject

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={`mx-auto min-h-screen px-4 sm:px-6 ${
          replayLayout
            ? 'max-w-[92rem] pb-8 lg:flex lg:h-screen lg:min-h-0 lg:flex-col lg:overflow-hidden lg:pb-4'
            : project
              ? 'max-w-[92rem] pb-16'
              : 'max-w-6xl pb-16'
        }`}
      >
        <header className={`flex shrink-0 items-center gap-3 sm:gap-4 ${loaded ? 'py-4 lg:py-3' : 'py-5'}`}>
          <button type="button" onClick={goHome} className="text-[28px] font-bold leading-none tracking-[-0.045em]" aria-label="Tracey, home">
            Tracey
          </button>
          {cliLive && <LivePill status={live.status} />}
          <nav className="ml-auto flex items-center gap-1.5 sm:gap-2.5">
            {(loaded || project) && (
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
              {!showProject && (
                <button type="button" onClick={startFinale} className="btn bg-tangerine !py-1.5">
                  <ReceiptText size={15} />
                  <span className="hidden sm:inline">Session receipt</span>
                </button>
              )}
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
              <button
                type="button"
                onClick={() => folderRef.current?.click()}
                className="btn hidden bg-card !py-1.5 sm:inline-flex"
                title="Open a project folder to find what repeats across its sessions"
              >
                <FolderOpen size={15} />
                <span className="hidden xl:inline">Open folder</span>
              </button>
              <button type="button" onClick={() => fileRef.current?.click()} className="btn bg-ink text-paper !py-1.5" title="Open one session, or select several for a project summary">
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
            multiple
            className="hidden"
            onChange={(e) => {
              void openPicked({ files: [...(e.target.files ?? [])], fromFolder: false, folderName: null })
              e.target.value = ''
            }}
          />
          <input
            ref={folderRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              void openPicked(filesFromFolderInput(e.target.files))
              e.target.value = ''
            }}
          />
        </header>

        <ErrorBanner error={error} onDismiss={() => setError(null)} onPaste={openPaste} />

        {project && !busy && (
          <div role="tablist" aria-label="Project views" className="mb-4 flex w-fit max-w-full shrink-0 overflow-hidden rounded-[10px] border-2 border-ink bg-card shadow-[2px_2px_0_#18181b]">
            <TabButton active={tab === 'project'} onClick={() => setTab('project')}>
              <FolderOpen size={14} aria-hidden />
              Project summary
              <span className="font-mono text-xs opacity-70">{project.report.sessions.length}</span>
            </TabButton>
            <TabButton active={tab === 'replay'} onClick={() => setTab('replay')}>
              <Play size={12} fill="currentColor" aria-hidden />
              <span className="max-w-[14rem] truncate">Replay{loaded ? `: ${filename}` : ''}</span>
            </TabButton>
          </div>
        )}

        {busy ? (
          <section role="status" className="card mx-auto mt-10 max-w-md p-6 text-center">
            <p className="font-bold">Reading sessions</p>
            <p className="mt-1 font-mono text-sm text-muted">
              {fmt(Math.min(busy.done + 1, busy.total))} of {fmt(busy.total)}
            </p>
            <div className="mt-4 h-2 overflow-hidden rounded-full border-2 border-ink bg-paper" aria-hidden>
              <div className="h-full bg-tangerine transition-[width]" style={{ width: `${(busy.done / Math.max(busy.total, 1)) * 100}%` }} />
            </div>
          </section>
        ) : showProject && project ? (
          <ProjectSummary project={project} scrub={blur ? projectScrub : null} currentSession={loaded?.projectIndex ?? null} onOpen={openProjectSession} />
        ) : !loaded || !trace || !s || !step ? (
          <EmptyState
            dragging={dragging}
            onOpen={() => fileRef.current?.click()}
            onOpenFolder={() => folderRef.current?.click()}
            onDemo={loadDemo}
            onPaste={openPaste}
          />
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

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`flex min-w-0 items-center gap-1.5 border-ink px-3.5 py-1.5 text-sm font-semibold [&:not(:first-child)]:border-l-2 ${active ? 'bg-ink text-paper' : 'hover:bg-paper'}`}
    >
      {children}
    </button>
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

const LIVE_LABEL: Record<LiveStatus, { text: string; dot: string; title: string }> = {
  connecting: { text: 'Connecting…', dot: 'bg-muted/60', title: 'Connecting to the tracey CLI' },
  live: { text: 'Live', dot: 'bg-emerald', title: 'Following the session: new steps appear as the agent writes them' },
  reconnecting: { text: 'Reconnecting…', dot: 'bg-tangerine', title: 'Lost the tracey CLI; trying again. Nothing is missed: it catches up when it reconnects' },
  offline: { text: 'Offline', dot: 'bg-muted/60', title: 'Not connected to the tracey CLI. Run tracey --open again to follow the session' },
}

/** Connection state of live tailing, next to the wordmark. */
function LivePill({ status }: { status: LiveStatus }) {
  const l = LIVE_LABEL[status]
  return (
    <span role="status" title={l.title} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-2 py-0.5 text-[12px] font-medium text-muted">
      <span className="relative flex size-2">
        {status === 'live' && <span className="absolute inset-0 animate-ping rounded-full bg-emerald opacity-60 motion-reduce:hidden" />}
        <span className={`relative size-2 rounded-full ${l.dot}`} />
      </span>
      {l.text}
    </span>
  )
}
