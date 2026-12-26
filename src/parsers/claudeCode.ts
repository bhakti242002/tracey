// Claude Code adapter: session transcripts at ~/.claude/projects/<project>/<session>.jsonl.
// Each line is one JSON entry. Only `user` and `assistant` entries carry conversation content;
// the rest (mode, permission-mode, attachment, file-history-snapshot, api-request-*, progress, ...)
// is bookkeeping and is dropped.
import { analyze } from './analyze'
import type { AdapterOutput, CallUsage, ParseResult, RawStep, Tokens, TraceAdapter } from './types'

type Json = Record<string, any>

const CONTENT_TYPES = new Set(['user', 'assistant'])

function blockText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((c: Json) => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[image]' : JSON.stringify(c, null, 2))).join('\n')
  }
  return JSON.stringify(content, null, 2) ?? ''
}

function readTokens(usage: Json | undefined): Tokens | null {
  if (!usage) return null
  const input = usage.input_tokens || 0
  const cacheRead = usage.cache_read_input_tokens || 0
  const cacheWrite = usage.cache_creation_input_tokens || 0
  return { input, cacheRead, cacheWrite, total: input + cacheRead + cacheWrite }
}

export function splitJsonl(text: string): { entries: Json[]; skippedLines: number } {
  let skippedLines = 0
  const entries: Json[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const v = JSON.parse(line)
      if (v && typeof v === 'object' && !Array.isArray(v)) entries.push(v)
      else skippedLines++
    } catch {
      skippedLines++
    }
  }
  return { entries, skippedLines }
}

/** Extract steps and per-call usage from parsed entries. */
export function extract(entries: Json[]): AdapterOutput {
  const steps: RawStep[] = []
  const toolCalls = new Map<string, { name: string; input: Json; callId?: string }>()
  const calls = new Map<string, CallUsage>()
  // Claude Code writes one entry per content block (parallel tool calls included), each repeating
  // the API call's usage. Keying by message id counts each call once.
  const callTokens = new Map<string, Tokens>()
  let model: string | null = null
  let cwd: string | null = null
  let sessionId: string | null = null
  let firstTs: number | null = null
  let lastTs: number | null = null

  for (let entry of entries) {
    if (!cwd && typeof entry.cwd === 'string') cwd = entry.cwd
    if (!sessionId && typeof entry.sessionId === 'string' && entry.sessionId) sessionId = entry.sessionId
    if (entry.timestamp) {
      const t = Date.parse(entry.timestamp)
      if (!Number.isNaN(t)) {
        firstTs ??= t
        lastTs = t
      }
    }
    // Bare API messages ({ role, content }) are accepted too, e.g. pasted from an SDK log.
    if (!entry.type && (entry.role === 'user' || entry.role === 'assistant') && 'content' in entry) entry = { type: entry.role, message: entry }
    if (!CONTENT_TYPES.has(entry.type) || entry.isMeta || !entry.message) continue

    const msg = entry.message
    // Synthetic assistant messages (model "<synthetic>", e.g. after an interrupted turn) carry
    // all-zero usage. They aren't API calls; counting them would fake a context drop and then a spike.
    const synthetic = typeof msg.model === 'string' && msg.model.startsWith('<')
    const read = entry.type === 'assistant' && !synthetic ? readTokens(msg.usage) : null
    const tokens = read && read.total > 0 ? read : null
    const callId: string | undefined = tokens ? (msg.id ?? entry.uuid ?? `call-${callTokens.size}`) : undefined
    if (tokens && callId && !callTokens.has(callId)) {
      callTokens.set(callId, tokens)
      const u = msg.usage
      // Split cache writes by TTL when the transcript records it; otherwise assume the default 5-minute TTL.
      const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0
      const w5m = u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(tokens.cacheWrite - w1h, 0)
      calls.set(callId, { input: tokens.input, cacheRead: tokens.cacheRead, cacheWrite5m: w5m, cacheWrite1h: w1h, output: u.output_tokens || 0 })
    }
    if (tokens && msg.model && typeof msg.model === 'string' && !msg.model.startsWith('<')) model = msg.model

    const blocks: Json[] = typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : Array.isArray(msg.content) ? msg.content : []

    for (const b of blocks) {
      const base = { tokens, callId, timestamp: entry.timestamp as string | undefined, raw: JSON.stringify(b, null, 2) }
      if (b.type === 'tool_use') {
        const input = b.input ?? {}
        toolCalls.set(b.id, { name: b.name, input, callId })
        const detail = JSON.stringify(input, null, 2)
        steps.push({ ...base, kind: 'tool_use', tool: b.name, toolUseId: b.id, label: b.name, input, detail, size: detail.length })
      } else if (b.type === 'tool_result') {
        const call = toolCalls.get(b.tool_use_id)
        const tool = call?.name ?? 'tool'
        const detail = blockText(b.content)
        steps.push({
          ...base,
          tokens: null,
          callId: call?.callId,
          kind: 'tool_result',
          tool,
          toolUseId: b.tool_use_id,
          input: call?.input,
          isError: b.is_error === true,
          label: b.is_error ? `${tool} failed` : `${tool} result`,
          detail,
          size: detail.length,
        })
      } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        const isUser = entry.type === 'user'
        steps.push({ ...base, kind: isUser ? 'prompt' : 'reply', label: isUser ? 'User' : 'Assistant', detail: b.text, size: b.text.length })
      } else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
        steps.push({ ...base, kind: 'thinking', label: 'Thinking', detail: b.thinking, size: b.thinking.length })
      }
      // Empty or redacted thinking, images and unknown block types carry nothing to show.
    }
  }

  return { steps, calls, callTokens, cwd, sessionId, model, firstTs, lastTs }
}

function parse(text: string): ParseResult {
  if (!text.trim()) return { ok: false, reason: 'That’s empty. Pick a Claude Code session file, or paste its JSONL lines.' }

  // Binary files decode to NUL bytes or lots of U+FFFD replacement characters.
  const sample = text.slice(0, 8192)
  const bad = (sample.match(/[\u0000\uFFFD]/g) ?? []).length
  if (bad > 0 && (sample.includes('\u0000') || bad / sample.length > 0.02)) {
    return { ok: false, reason: 'That looks like a binary file, not text. Tracey reads Claude Code session logs, which are plain-text JSONL.' }
  }

  let { entries, skippedLines } = splitJsonl(text)
  // Also accept a single JSON array of entries (some tools export that way).
  if (!entries.length && text.trim().startsWith('[')) {
    try {
      const arr = JSON.parse(text)
      if (Array.isArray(arr)) {
        entries = arr.filter((v) => v && typeof v === 'object')
        skippedLines = 0
      }
    } catch {
      /* fall through to the JSONL error */
    }
  }
  if (!entries.length) {
    return { ok: false, reason: 'That doesn’t look like a valid Claude Code .jsonl trace: none of its lines are JSON. Try another file or paste raw JSONL lines.' }
  }

  const out = extract(entries)
  if (!out.steps.length) {
    const n = entries.length
    return {
      ok: false,
      reason: `Found ${n.toLocaleString('en-US')} JSON ${n === 1 ? 'line' : 'lines'}, but no Claude Code messages (user, assistant, tool_use or tool_result). Session logs live in ~/.claude/projects/<project>/.`,
    }
  }
  return { ok: true, session: analyze(out, 'claude-code', skippedLines) }
}

export const claudeCode: TraceAdapter = {
  id: 'claude-code',
  name: 'Claude Code',
  // Any JSONL whose lines look like Claude Code entries. The adapter is also the fallback,
  // so its parse() produces the clearest error for input nothing else recognises.
  detect: (text) => /"type"\s*:\s*"(user|assistant)"/.test(text.slice(0, 200_000)),
  parse,
}
