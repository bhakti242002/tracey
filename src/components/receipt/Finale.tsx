import { AnimatePresence, motion, useMotionValue, useReducedMotion, useSpring, useTransform } from 'framer-motion'
import { Check, Copy, Download, EyeOff, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { defaultPreset, PRESETS, type PresetId } from '../../lib/cost'
import type { TraceSession } from '../../parsers'
import { sfx } from '../../lib/sfx'
import { Robot } from '../room/Robot'
import { Receipt, receiptText } from './Receipt'

interface Props {
  open: boolean
  onClose: () => void
  trace: TraceSession
  filename: string
  soundOn: boolean
  blur: boolean
  onBlur: (v: boolean) => void
}

/** The agent steps forward and hands you a thermal receipt for the session. */
export function Finale({ open, onClose, trace, filename, soundOn, blur, onBlur }: Props) {
  const [preset, setPreset] = useState<PresetId>(() => defaultPreset(trace.summary.model))
  useEffect(() => setPreset(defaultPreset(trace.summary.model)), [trace.summary.model])
  const reduce = useReducedMotion()
  const [copied, setCopied] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Mouse-follow tilt.
  const mx = useMotionValue(0)
  const my = useMotionValue(0)
  const rotateY = useSpring(useTransform(mx, [-0.5, 0.5], [-12, 12]), { stiffness: 150, damping: 18 })
  const rotateX = useSpring(useTransform(my, [-0.5, 0.5], [9, -9]), { stiffness: 150, damping: 18 })

  useEffect(() => {
    if (!open) return
    setCopied(false)
    // Open at the top of the receipt: title, verdict stamp and stats first.
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: 0 }))
    const t = setTimeout(() => {
      closeRef.current?.focus({ preventScroll: true })
      scrollRef.current?.scrollTo({ top: 0 })
    }, 50)
    // The printer zip, timed to the receipt sliding out.
    const zip = soundOn ? setTimeout(() => sfx.zip(), reduce ? 0 : 550) : undefined
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(t)
      clearTimeout(zip)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose, soundOn, reduce])

  const copy = async () => {
    await navigator.clipboard.writeText(receiptText(trace, filename, preset))
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  const download = () => {
    const blob = new Blob([receiptText(trace, filename, preset) + '\n'], { type: 'text/plain' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${filename.replace(/\.jsonl$/, '') || 'session'}-receipt.txt`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center bg-paper/85 p-3 backdrop-blur-[3px] sm:p-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Session receipt"
        >
          {/* Always fits the viewport: price toggle on top, receipt scrolls inside, actions pinned below. */}
          <div className="flex max-h-[90vh] w-full max-w-[40rem] flex-col" onClick={(e) => e.stopPropagation()}>
            <motion.div
              className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1.5 pb-3"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: reduce ? 0 : 0.3 }}
            >
              <span className="text-sm font-medium text-muted">Price it as <span className="text-xs">(est. API list price)</span></span>
              <div className="flex overflow-hidden rounded-[10px] border-2 border-ink bg-card shadow-[2px_2px_0_#18181b]" role="radiogroup" aria-label="Model pricing">
                {(Object.keys(PRESETS) as PresetId[]).map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={preset === id}
                    onClick={() => setPreset(id)}
                    className={`border-ink px-3 py-1 text-sm font-semibold [&:not(:first-child)]:border-l-2 ${preset === id ? 'bg-ink text-paper' : 'hover:bg-paper'}`}
                  >
                    {PRESETS[id].label}
                  </button>
                ))}
              </div>
            </motion.div>

            <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain rounded-lg">
              <div
                className="flex items-start justify-center gap-1 px-2 pb-3 pt-1"
                style={{ perspective: 1000 }}
                onMouseMove={(e) => {
                  if (reduce) return
                  const r = e.currentTarget.getBoundingClientRect()
                  mx.set((e.clientX - r.left) / r.width - 0.5)
                  my.set((e.clientY - r.top) / r.height - 0.5)
                }}
                onMouseLeave={() => {
                  mx.set(0)
                  my.set(0)
                }}
              >
                <motion.div
                  style={{ rotateX, rotateY, transformStyle: 'preserve-3d' }}
                  initial={{ scale: 0.6, z: -300, y: 60, opacity: 0 }}
                  animate={{ scale: 1, z: 0, y: 0, opacity: 1 }}
                  exit={{ scale: 0.8, y: 40, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 130, damping: 18 }}
                  className="flex items-start"
                >
                  {/* The receipt prints out of the agent's printer, top first. */}
                  <div className="relative overflow-hidden drop-shadow-[6px_8px_0_rgba(24,24,27,0.18)]" style={{ transform: 'translateZ(30px)' }}>
                    <motion.div
                      initial={{ y: '-102%' }}
                      animate={{ y: 0 }}
                      transition={{ delay: reduce ? 0 : 0.45, duration: reduce ? 0 : 1.2, ease: [0.22, 0.9, 0.3, 1] }}
                    >
                      <Receipt trace={trace} filename={filename} preset={preset} />
                    </motion.div>
                  </div>
                  {/* Tracey stands beside the receipt, so it never pushes the receipt off screen. */}
                  <div className="sticky top-16 z-10 -ml-4 mt-16 shrink-0 sm:top-24 sm:mt-24" style={{ transform: 'translateZ(60px)' }}>
                    <Robot mood="presenting" walking={false} className="h-[96px] w-[70px] sm:h-[150px] sm:w-[110px]" />
                  </div>
                </motion.div>
              </div>
            </div>

            <motion.div
              className="card mt-3 flex shrink-0 flex-wrap items-center justify-center gap-2 !rounded-xl p-2.5"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: reduce ? 0 : 0.5 }}
            >
              <button type="button" onClick={copy} className="btn bg-ink !px-3 !py-1.5 text-paper">
                {copied ? <Check size={15} /> : <Copy size={15} />}
                {copied ? 'Copied' : 'Copy as text'}
              </button>
              <button type="button" onClick={download} className="btn bg-card !px-3 !py-1.5">
                <Download size={15} />
                Download .txt
              </button>
              <button type="button" onClick={() => onBlur(!blur)} aria-pressed={blur} className={`btn !px-3 !py-1.5 ${blur ? 'bg-ink text-paper' : 'bg-card'}`}>
                <EyeOff size={15} />
                {blur ? 'Filenames blurred' : 'Blur filenames'}
              </button>
              <button ref={closeRef} type="button" onClick={onClose} className="btn bg-card !px-3 !py-1.5" aria-label="Close receipt">
                <X size={15} />
                Close
              </button>
            </motion.div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
