import { AnimatePresence, motion } from 'framer-motion'
import { ClipboardPaste, TriangleAlert, X } from 'lucide-react'

interface Props {
  error: { title: string; reason: string } | null
  onDismiss: () => void
  onPaste: () => void
}

/** Inline error for a file or paste that couldn't be loaded. The current screen stays as it was. */
export function ErrorBanner({ error, onDismiss, onPaste }: Props) {
  return (
    <AnimatePresence initial={false}>
      {error && (
        <motion.div
          key={error.title + error.reason}
          role="alert"
          initial={{ opacity: 0, y: -8, height: 0 }}
          animate={{ opacity: 1, y: 0, height: 'auto' }}
          exit={{ opacity: 0, y: -8, height: 0 }}
          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
          className="overflow-hidden"
        >
          <div className="mb-5 flex flex-wrap items-start gap-3 rounded-[14px] border-2 border-ink bg-[#ffe6da] p-4 shadow-[4px_4px_0_#ff5a1f]">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border-2 border-ink bg-tangerine">
              <TriangleAlert size={17} strokeWidth={2.4} aria-hidden />
            </span>
            <div className="min-w-0 flex-1 basis-60">
              <p className="font-bold">{error.title}</p>
              <p className="mt-0.5 text-[14px] leading-snug">{error.reason}</p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={onPaste} className="btn bg-card !py-1.5">
                <ClipboardPaste size={15} />
                Paste JSONL
              </button>
              <button type="button" onClick={onDismiss} aria-label="Dismiss error" className="grid h-9 w-9 place-items-center rounded-lg hover:bg-ink/10">
                <X size={17} />
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
