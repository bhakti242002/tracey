import { AnimatePresence, motion } from 'framer-motion'
import { Check, ClipboardCopy, FileText, Play, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

interface Props {
  open: boolean
  onClose: () => void
  /** Validate and load pasted text. Returns an error message, or null when it loaded. */
  onLoad: (text: string) => string | null
  /** The loaded session's original JSONL, if any. */
  currentText: string | null
  currentName: string | null
  blurOn: boolean
}

/** Bigger sessions aren't put in the textarea automatically; it gets slow. The button still can. */
const PREFILL_MAX_CHARS = 2_000_000

/** Copy text, falling back to a hidden textarea where the async clipboard API is unavailable. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    return ok
  }
}

const PLACEHOLDER = `{"type":"user","message":{"role":"user","content":"Fix the failing test"}}
{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"npm test"}}],"usage":{"input_tokens":3,"cache_read_input_tokens":18000,"output_tokens":40}}}
…`

export function PasteModal({ open, onClose, onLoad, currentText, currentName, blurOn }: Props) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)

  // Opening with a session loaded shows its JSONL, ready to inspect, edit, copy or reload.
  useEffect(() => {
    if (!open) return
    setError(null)
    setCopied(null)
    setText(currentText && currentText.length <= PREFILL_MAX_CHARS ? currentText : '')
    requestAnimationFrame(() => areaRef.current?.scrollTo({ top: 0 }))
  }, [open, currentText])

  useEffect(() => {
    if (!open) return
    // Focus with the caret at the start, so a prefilled session shows its first lines.
    const t = setTimeout(() => {
      const el = areaRef.current
      if (!el) return
      el.focus({ preventScroll: true })
      el.setSelectionRange(0, 0)
      el.scrollTop = 0
    }, 60)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(t)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  const load = () => {
    const err = onLoad(text)
    if (err) setError(err)
    else {
      setText('')
      onClose()
    }
  }

  const fillCurrent = () => {
    if (!currentText) return
    setText(currentText)
    setError(null)
    requestAnimationFrame(() => {
      areaRef.current?.focus()
      areaRef.current?.setSelectionRange(0, 0)
      areaRef.current?.scrollTo({ top: 0 })
    })
  }

  const copyCurrent = async () => {
    if (!currentText) return
    setCopied((await copyText(currentText)) ? 'ok' : 'failed')
    setTimeout(() => setCopied(null), 1800)
  }

  const showingCurrent = !!currentText && text === currentText

  const lines = text ? text.split(/\r?\n/).filter((l) => l.trim()).length : 0

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/30 p-0 backdrop-blur-[2px] sm:items-center sm:p-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="paste-title"
            className="card flex max-h-[92vh] w-full max-w-3xl flex-col !rounded-b-none sm:!rounded-[14px]"
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 30, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 380, damping: 32 }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-start justify-between gap-4 border-b-2 border-ink px-5 py-4">
              <div>
                <h2 id="paste-title" className="text-lg font-bold">{currentText ? 'Session JSONL' : 'Paste JSONL'}</h2>
                <p className="text-[13px] text-muted">
                  {showingCurrent
                    ? `This is ${currentName ?? 'the loaded session'}. Edit it and load it again, copy it, or replace it with another trace.`
                    : 'One JSON object per line, straight from a Claude Code session file. It’s read here, in your browser.'}
                </p>
              </div>
              <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg hover:bg-ink/10">
                <X size={18} />
              </button>
            </header>

            <div className="flex min-h-0 flex-1 flex-col gap-3 p-5">
              <textarea
                ref={areaRef}
                value={text}
                onChange={(e) => {
                  setText(e.target.value)
                  if (error) setError(null)
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && text.trim()) load()
                }}
                spellCheck={false}
                placeholder={PLACEHOLDER}
                aria-label="JSONL trace"
                className="min-h-[16rem] flex-1 resize-y rounded-lg border-2 border-ink bg-paper p-3 font-mono text-[12px] leading-relaxed text-ink placeholder:text-muted/60 focus:outline-none focus-visible:shadow-[0_0_0_3px_#ff5a1f]"
              />
              {error && (
                <p role="alert" className="flex items-start gap-2 rounded-lg border-2 border-ink bg-[#ffe6da] px-3 py-2 text-[13.5px] leading-snug">
                  <TriangleAlert size={16} className="mt-0.5 shrink-0 text-tangerine" strokeWidth={2.5} />
                  {error}
                </p>
              )}
              {currentText && blurOn && (
                <p className="text-[12.5px] text-muted">
                  Blur filenames only changes what’s on screen. Copy current JSONL copies the original file, real paths included.
                </p>
              )}
            </div>

            <footer className="flex flex-wrap items-center gap-2.5 border-t-2 border-dashed border-line px-5 py-4">
              <button type="button" onClick={load} disabled={!text.trim()} className="btn bg-tangerine">
                <Play size={14} fill="currentColor" />
                {showingCurrent ? 'Reload trace' : 'Load trace'}
              </button>
              {currentText && !showingCurrent && (
                <button type="button" onClick={fillCurrent} className="btn bg-card">
                  <FileText size={15} />
                  Load current JSONL
                </button>
              )}
              {currentText && (
                <button type="button" onClick={copyCurrent} className="btn bg-card" title={currentName ? `Copy ${currentName}` : undefined}>
                  {copied === 'ok' ? <Check size={15} /> : <ClipboardCopy size={15} />}
                  {copied === 'ok' ? 'Copied' : copied === 'failed' ? 'Copy blocked by the browser' : 'Copy current JSONL'}
                </button>
              )}
              {text && (
                <button type="button" onClick={() => { setText(''); areaRef.current?.focus() }} className="btn bg-card">
                  Clear
                </button>
              )}
              <span className="ml-auto font-mono text-xs text-muted">
                {lines ? `${lines.toLocaleString('en-US')} ${lines === 1 ? 'line' : 'lines'}` : 'Ctrl+Enter to load'}
              </span>
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
