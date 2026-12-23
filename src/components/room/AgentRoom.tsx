import { AnimatePresence, motion } from 'framer-motion'
import { Check, FileText, MessageSquare } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { bubbleFor, moodFor, short, stationFor, type Station } from '../../lib/describe'
import { compact } from '../../lib/format'
import type { TraceStep } from '../../parsers'
import { Robot } from './Robot'

interface Props {
  step: TraceStep | null
  /** Context tokens the agent is carrying at this step. */
  context: number
  peak: number
  speed?: number
  /** Walk to the front of the stage to hand over the receipt. */
  presenting?: boolean
  className?: string
}

const STATIONS: { id: Station; label: string; x: number }[] = [
  { id: 'shelf', label: 'File shelf', x: 9 },
  { id: 'workbench', label: 'Workbench', x: 32 },
  { id: 'terminal', label: 'Terminal', x: 55 },
  { id: 'chat', label: 'Chat desk', x: 76 },
]
/** Tracey stands right of the station it is using, with room for the meter between them. */
const STAND_OFFSET = 12
const CENTER = 50
const BUBBLE_MAX = 250
const EDGE = 12

const basename = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p

/** Meter colour by absolute context size, so a bloated session looks bloated. */
function meterTone(tokens: number) {
  if (tokens >= 100_000) return { fill: '#ff5a1f', pulse: true }
  if (tokens >= 40_000) return { fill: '#f5a524', pulse: false }
  return { fill: '#10b981', pulse: false }
}

/** Keep a bubble of width w centred on cx inside a stage of width W; returns its left edge and tail offset. */
function clampBubble(cx: number, W: number) {
  const w = Math.min(BUBBLE_MAX, W - EDGE * 2)
  const left = Math.min(Math.max(cx - w / 2, EDGE), W - w - EDGE)
  const tail = Math.min(Math.max(cx - left, 18), w - 18)
  return { left, w, tail }
}

export function AgentRoom({ step, context, peak, speed = 1, presenting = false, className = '' }: Props) {
  const station = stationFor(step)
  const mood = presenting ? 'presenting' : moodFor(step)
  const bubble = presenting ? { text: 'All done. Here’s your receipt.', tone: 'agent' as const } : bubbleFor(step)
  const x = presenting ? CENTER : STATIONS.find((s) => s.id === station)!.x + STAND_OFFSET

  const stageRef = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(800)
  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width))
    ro.observe(el)
    setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  const prevX = useRef(x)
  const [facing, setFacing] = useState<1 | -1>(-1)
  const [walking, setWalking] = useState(false)
  useEffect(() => {
    if (x !== prevX.current) setFacing(x > prevX.current ? 1 : -1)
    prevX.current = x
  }, [x])
  // On arrival it turns to its station (on its left); at the front it faces you.
  const face = walking ? facing : presenting ? 1 : -1

  const walkSeconds = Math.max(0.3, 0.95 / Math.sqrt(speed))
  const tone = meterTone(context)
  const fill = peak ? Math.min(context / peak, 1) : 0
  const key = presenting ? 'present' : (step?.idx ?? 0)
  const errored = !presenting && step?.kind === 'tool_result' && !!step.oops
  const passed = !presenting && step?.kind === 'tool_result' && !step.oops

  const agentBubble = clampBubble((x / 100) * W, W)
  const chatX = STATIONS[3].x
  const userBubble = clampBubble((chatX / 100) * W, W)

  return (
    <div
      ref={stageRef}
      className={`card relative h-[290px] overflow-hidden !bg-[#fbf9f4] sm:h-[350px] ${className}`}
      role="img"
      aria-label={presenting ? 'Tracey, handing over the receipt' : step ? `Tracey at the ${station}` : 'Tracey, waiting'}
    >
      {/* Wall: dot paper */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(rgba(24,24,27,0.09)_1px,transparent_1.2px)] bg-[size:18px_18px]" />
      {/* Floor: ink line with hatching */}
      <div className="absolute inset-x-0 bottom-0 h-[22%] border-t-2 border-ink bg-[repeating-linear-gradient(135deg,rgba(24,24,27,0.07)_0_2px,transparent_2px_9px)]" />

      {STATIONS.map((s) => {
        const active = !presenting && s.id === station && !!step
        return (
          <div key={s.id} className="absolute bottom-[22%] -translate-x-1/2" style={{ left: `${s.x}%` }}>
            <div className="origin-bottom scale-[0.64] sm:scale-100">
              {s.id === 'shelf' && <Shelf active={active} glow={active && mood === 'working'} dizzy={active && mood === 'dizzy'} />}
              {s.id === 'workbench' && <Workbench active={active} typing={active && mood === 'working'} saved={active && passed} speed={speed} />}
              {s.id === 'terminal' && <Terminal active={active} step={active ? step : null} errored={active && errored} passed={active && passed} />}
              {s.id === 'chat' && <ChatDesk active={active} />}
            </div>
            <span
              className={`absolute left-1/2 top-full mt-2.5 -translate-x-1/2 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold transition-colors sm:mt-4 sm:text-xs ${
                active ? 'bg-ink text-paper' : 'text-muted'
              }`}
            >
              {s.label}
            </span>
          </div>
        )
      })}

      {/* The user's message arrives at the chat desk */}
      <AnimatePresence>
        {!presenting && step?.kind === 'prompt' && (
          <Bubble key={`in-${key}`} left={userBubble.left} width={userBubble.w} tail={userBubble.tail} className="top-[7%]" tone="user">
            <span className="mb-0.5 block text-[11px] font-semibold text-[#d6d0c4]">You</span>
            {short(step.detail, 120)}
          </Bubble>
        )}
      </AnimatePresence>

      {/* The agent's own bubble, clamped inside the stage */}
      <AnimatePresence mode="wait">
        {bubble && !walking && (
          <Bubble
            key={`b-${key}`}
            left={agentBubble.left}
            width={agentBubble.w}
            tail={agentBubble.tail}
            className="bottom-[calc(22%+80px)] sm:bottom-[calc(22%+102px)]"
            tone={bubble.tone}
           
          >
            {bubble.text}
          </Bubble>
        )}
      </AnimatePresence>

      {/* The agent */}
      <motion.div
        className="absolute bottom-[22%] z-10 -translate-x-1/2"
        initial={false}
        animate={{ left: `${x}%` }}
        transition={{ duration: presenting ? 0.9 : walkSeconds, ease: 'easeInOut' }}
        onAnimationStart={() => setWalking(true)}
        onAnimationComplete={() => setWalking(false)}
      >
        <div className="relative">
          {/* Footstep dust, kicked up behind it */}
          <AnimatePresence>
            {walking &&
              [0, 1, 2].map((i) => (
                <motion.span
                  key={`dust-${i}`}
                  className="pointer-events-none absolute bottom-0 left-1/2 h-3 w-3 rounded-full border-2 border-ink/25 bg-paper"
                  initial={{ opacity: 0, x: -facing * 6, y: 0, scale: 0.3 }}
                  animate={{ opacity: [0, 0.9, 0], x: -facing * (22 + i * 8), y: -6 - i * 3, scale: [0.3, 1.2, 1.5] }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.55, repeat: Infinity, delay: i * 0.18, ease: 'easeOut' }}
                />
              ))}
          </AnimatePresence>

          {/* Context backpack meter */}
          <div className="absolute -left-7 bottom-6 flex flex-col items-center gap-1 sm:-left-9 sm:bottom-7" title={`${context.toLocaleString()} tokens in context`}>
            <div className="relative h-9 w-3 overflow-hidden rounded-[3px] border-2 border-ink bg-card sm:h-11 sm:w-3.5">
              <motion.div
                className={`absolute inset-x-0 bottom-0 ${tone.pulse ? 'animate-pulse' : ''}`}
                style={{ backgroundColor: tone.fill }}
                initial={false}
                animate={{ height: `${fill * 100}%` }}
                transition={{ type: 'spring', stiffness: 120, damping: 20 }}
              />
            </div>
            <span className="rounded bg-ink px-1 font-mono text-[9px] leading-tight text-paper tabular-nums sm:text-[10px]">{compact(context)}</span>
          </div>

          <div style={{ transform: `scaleX(${face})` }} className="transition-transform duration-150">
            <Robot mood={mood} walking={walking} speed={speed} className="h-16 w-12 sm:h-[84px] sm:w-[62px]" />
          </div>

          {/* The file it's carrying */}
          <AnimatePresence>
            {!presenting && station === 'shelf' && step?.kind === 'tool_use' && typeof step.input?.file_path === 'string' && !walking && (
              <motion.div
                key={`file-${key}`}
                initial={{ opacity: 0, x: -44, y: -12, scale: 0.6, rotate: -12 }}
                animate={{ opacity: 1, x: 0, y: 0, scale: 1, rotate: -4 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ type: 'spring', stiffness: 260, damping: 20 }}
                className={`absolute bottom-7 left-1/2 flex max-w-[9.5rem] -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-md border-2 border-ink px-1.5 py-0.5 font-mono text-[10px] shadow-[2px_2px_0_#18181b] ${
                  step.oops ? 'bg-tangerine text-ink' : 'bg-card text-ink'
                }`}
              >
                <FileText size={11} className="shrink-0" />
                <span className="truncate">{basename(step.input.file_path)}</span>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>
    </div>
  )
}

function Bubble({
  left,
  width,
  tail,
  tone,
  className,
  children,
}: {
  left: number
  width: number
  tail: number
  tone: 'agent' | 'thought' | 'oops' | 'user'
  className: string
  children: React.ReactNode
}) {
  const styles = {
    agent: 'bg-card text-ink',
    user: 'bg-ink text-paper',
    thought: 'bg-card text-ink italic border-dashed',
    oops: 'bg-tangerine text-ink font-semibold',
  }[tone]
  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.92 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -4, scale: 0.96 }}
      transition={{ type: 'spring', stiffness: 380, damping: 26 }}
      style={{ left, width, transformOrigin: `${tail}px 100%` }}
      className={`absolute z-20 rounded-xl border-2 border-ink px-3 py-2 text-[12px] leading-snug shadow-[3px_3px_0_#18181b] [overflow-wrap:break-word] sm:text-[13px] ${styles} ${className}`}
    >
      {children}
      {/* Tail */}
      <span
        className={`absolute -bottom-[7px] h-3 w-3 rotate-45 border-b-2 border-r-2 border-ink ${tone === 'user' ? 'bg-ink' : tone === 'oops' ? 'bg-tangerine' : 'bg-card'} ${tone === 'thought' ? 'border-dashed' : ''}`}
        style={{ left: tail - 6 }}
      />
    </motion.div>
  )
}

/* ---------- Stations ---------- */

const SPINES = [
  [10, 26, 'bg-[#e9e3d6]'], [8, 30, 'bg-card'], [11, 24, 'bg-[#d6d0c4]'], [9, 28, 'bg-[#e9e3d6]'], [7, 22, 'bg-card'],
] as const

function Shelf({ active, glow, dizzy }: { active: boolean; glow: boolean; dizzy: boolean }) {
  return (
    <div className={`relative w-[104px] rounded-t-md border-x-[3px] border-t-[3px] border-ink bg-card px-1.5 pt-1 ${active ? 'shadow-[3px_0_0_#18181b]' : ''}`}>
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex h-[38px] items-end gap-[3px] border-b-[3px] border-ink px-0.5">
          {SPINES.map(([w, h, c], i) => {
            const lit = row === 1 && i === 2
            const on = lit && (glow || dizzy)
            return (
              <motion.span
                key={i}
                className={`rounded-t-[2px] border-[1.5px] border-b-0 border-ink ${on ? 'bg-tangerine' : c}`}
                style={{ width: w, height: h - row * 2 }}
                animate={on ? { y: dizzy ? [-6, -2, -6] : -6, rotate: dizzy ? [-6, 6, -6] : 0 } : { y: 0, rotate: 0 }}
                transition={dizzy ? { duration: 0.6, repeat: Infinity } : { type: 'spring', stiffness: 300, damping: 15 }}
              />
            )
          })}
        </div>
      ))}
    </div>
  )
}

const GLYPHS = ['{ }', ';', '</>', '=>', '+', '( )']

function Workbench({ active, typing, saved, speed }: { active: boolean; typing: boolean; saved: boolean; speed: number }) {
  return (
    <div className="relative w-[120px]">
      <div className={`mx-auto mb-1.5 h-[54px] w-[88px] rounded-md border-2 border-ink bg-card p-1.5 ${active ? 'shadow-[2px_2px_0_#18181b]' : ''}`}>
        {[70, 45, 85, 55, 30].map((w, i) => (
          <motion.span
            key={i}
            className={`mb-[4px] block h-[4px] rounded-full ${typing && (i === 2 || i === 3) ? 'bg-tangerine' : saved ? 'bg-emerald' : 'bg-[#d6d0c4]'}`}
            initial={false}
            animate={typing ? { width: [`${w * 0.25}%`, `${w}%`] } : { width: `${w}%` }}
            transition={typing ? { duration: 0.45 / speed + 0.2, repeat: Infinity, delay: i * 0.1 } : { duration: 0.2 }}
          />
        ))}
      </div>
      <div className="h-[6px] rounded-sm bg-ink" />
      <div className="flex justify-between px-2">
        <span className="h-9 w-[5px] bg-ink" />
        <span className="h-9 w-[5px] bg-ink" />
      </div>

      <AnimatePresence>
        {typing &&
          GLYPHS.map((g, i) => (
            <motion.span
              key={g}
              className="pointer-events-none absolute left-1/2 top-6 font-mono text-[11px] font-bold text-tangerine"
              initial={{ opacity: 0, x: 0, y: 0 }}
              animate={{ opacity: [0, 1, 0], x: (i - 2.5) * 17, y: -48 - (i % 3) * 10, rotate: (i - 2.5) * 10 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 1.05 / Math.sqrt(speed), repeat: Infinity, delay: i * 0.16, ease: 'easeOut' }}
            >
              {g}
            </motion.span>
          ))}
        {saved && <Badge key="saved" />}
      </AnimatePresence>
    </div>
  )
}

function Badge() {
  return (
    <motion.span
      className="absolute -top-3 right-1 grid h-7 w-7 place-items-center rounded-full border-2 border-ink bg-emerald text-ink"
      initial={{ scale: 0, rotate: -40 }}
      animate={{ scale: 1, rotate: 0 }}
      exit={{ scale: 0 }}
      transition={{ type: 'spring', stiffness: 500, damping: 16 }}
    >
      <Check size={15} strokeWidth={3.2} />
    </motion.span>
  )
}

function Terminal({ active, step, errored, passed }: { active: boolean; step: TraceStep | null; errored: boolean; passed: boolean }) {
  const cmd = typeof step?.input?.command === 'string' ? step.input.command : (step?.input?.url ?? step?.input?.query ?? '')
  const resultLine = step?.kind === 'tool_result' ? short(step.detail.split('\n').filter((l) => l.trim() && !/^Shell cwd/.test(l)).pop() ?? '', 30) : ''
  return (
    <motion.div
      className="relative w-[120px]"
      animate={errored ? { x: [0, -6, 6, -5, 5, -2, 0], rotate: [0, -1.5, 1.5, -1, 0] } : { x: 0, rotate: 0 }}
      transition={{ duration: 0.5 }}
    >
      <div
        className={`mx-auto h-[68px] w-[98px] overflow-hidden rounded-md border-[3px] border-ink px-1.5 py-1 font-mono text-[8px] leading-[1.35] transition-colors duration-300 ${
          errored ? 'bg-tangerine text-ink' : passed ? 'bg-emerald text-ink' : 'bg-ink text-[#d6d0c4]'
        } ${active ? 'shadow-[3px_3px_0_#18181b]' : ''}`}
      >
        <div className="truncate">$ {cmd ? short(cmd, 40) : '_'}</div>
        {step?.kind === 'tool_use' && (
          <motion.span className="inline-block h-2 w-1 bg-current" animate={{ opacity: [1, 0, 1] }} transition={{ duration: 0.8, repeat: Infinity }} />
        )}
        {resultLine && <div className="mt-1 line-clamp-3 font-semibold [overflow-wrap:anywhere]">{resultLine}</div>}
      </div>
      <div className="mx-auto h-2 w-3 bg-ink" />
      <div className="h-[6px] rounded-sm bg-ink" />
      <div className="flex justify-between px-2">
        <span className="h-7 w-[5px] bg-ink" />
        <span className="h-7 w-[5px] bg-ink" />
      </div>

      <AnimatePresence>
        {errored &&
          [0, 1, 2, 3].map((i) => (
            <motion.span
              key={`smoke-${i}`}
              className="pointer-events-none absolute left-1/2 top-0 h-6 w-6 rounded-full border-2 border-ink/30 bg-[#d6d0c4]"
              initial={{ opacity: 0, x: (i - 1.5) * 10, y: 0, scale: 0.4 }}
              animate={{ opacity: [0, 0.9, 0], y: -54, x: (i - 1.5) * 20, scale: 1.6 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 1.5, repeat: Infinity, delay: i * 0.33, ease: 'easeOut' }}
            />
          ))}
        {passed && <Badge key="ok" />}
      </AnimatePresence>
    </motion.div>
  )
}

function ChatDesk({ active }: { active: boolean }) {
  return (
    <div className="relative w-[96px]">
      <div className={`mx-auto mb-1.5 grid h-9 w-11 place-items-center rounded-md border-2 border-ink ${active ? 'bg-ink text-paper' : 'bg-card text-ink'}`}>
        <MessageSquare size={15} strokeWidth={2.2} />
      </div>
      <div className="h-[6px] rounded-sm bg-ink" />
      <div className="flex justify-between px-2">
        <span className="h-9 w-[5px] bg-ink" />
        <span className="h-9 w-[5px] bg-ink" />
      </div>
    </div>
  )
}
