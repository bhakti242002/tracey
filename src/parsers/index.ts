// Entry point for turning any supported agent log into a TraceSession.
import { claudeCode } from './claudeCode'
import { openCode } from './openCode'
import type { ParseResult, TraceAdapter, TraceStep } from './types'

export * from './types'
export { analyze, toolCallLabel, BLOAT_TOKENS, BLOAT_SHARE_OF_PEAK } from './analyze'

/** Checked in order; the first whose detect() matches parses the input. Claude Code is the fallback. */
export const ADAPTERS: TraceAdapter[] = [openCode, claudeCode]

/** Largest input Tracey will try to read; bigger files are almost certainly not one session log. */
export const MAX_TRACE_BYTES = 200 * 1024 * 1024

/**
 * Validate and parse by content, not file name. Uploaded files, pasted text and the CLI all come
 * through here. Never throws.
 */
export function parseTraceText(text: string): ParseResult {
  const adapter = ADAPTERS.find((a) => a.detect(text)) ?? claudeCode
  try {
    return adapter.parse(text)
  } catch (e) {
    return { ok: false, reason: `Tracey couldn’t read that trace (${e instanceof Error ? e.message : 'unknown error'}).` }
  }
}

export const isToolStep = (s: TraceStep) => s.kind === 'tool_use' || s.kind === 'tool_result'
