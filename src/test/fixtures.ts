// Builders for realistic Claude Code transcript entries, shared by the test suites.
import { parseTraceText, type TraceSession } from '../parsers'

// Claude Code writes one JSONL entry per content block. Entries from the same API call share
// message.id and each repeats the call's full usage, so asst() reproduces that exactly.

export type Json = Record<string, any>
let seq = 0
export const ts = () => new Date(Date.UTC(2026, 0, 1, 12, 0, seq++)).toISOString()

/** usage for one API call: cache read, cache write, fresh input, output. */
export const U = (cacheRead: number, cacheWrite: number, input = 3, output = 100) => ({
  input_tokens: input,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: cacheWrite,
  output_tokens: output,
})

export const user = (text: string): Json => ({ type: 'user', timestamp: ts(), message: { role: 'user', content: text } })

export function asst(id: string, usage: Json, ...blocks: Json[]): Json[] {
  return blocks.map((b) => ({
    type: 'assistant',
    timestamp: ts(),
    message: { id, role: 'assistant', model: 'claude-sonnet-5-6', content: [b], usage },
  }))
}

export const use = (id: string, name: string, input: Json): Json => ({ type: 'tool_use', id, name, input })

export const result = (toolUseId: string, content: string, isError = false): Json => ({
  type: 'user',
  timestamp: ts(),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }] },
})

export const jsonl = (...entries: (Json | Json[])[]) => entries.flat().map((e) => JSON.stringify(e)).join('\n')

export function parse(text: string): TraceSession {
  const r = parseTraceText(text)
  if (!r.ok) throw new Error(`expected a valid trace, got: ${r.reason}`)
  return r.session
}

export const flagsOf = (s: TraceSession, type: string) => s.steps.filter((x) => x.flags.some((f) => f.type === type))

/** A tool call made in its own API call, followed by its result. */
let callNo = 0
export function toolCall(name: string, input: Json, out = 'ok', isError = false, usage = U(1000, 10)): Json[] {
  const n = ++callNo
  return [...asst(`msg_${n}`, usage, use(`tu_${n}`, name, input)), result(`tu_${n}`, out, isError)]
}


/** Stamp a working directory on entries, as Claude Code does on every line. */
export const inCwd = (cwd: string, entries: Json[]): Json[] => entries.map((e) => ({ ...e, cwd }))

export interface Op {
  tool: string
  input: Json
  out?: string
  error?: boolean
  /** Tokens this tool's result adds to context (credited by the analyzer from the next call). */
  adds?: number
}

/**
 * A whole session where each op is its own API call and context grows by exactly op.adds after
 * each result, so attribution is predictable: op i's result is credited op.adds tokens.
 */
let sessionNo = 0
export function session(cwd: string, ops: Op[], base = 10_000): TraceSession {
  const n = ++sessionNo
  let ctx = base
  const entries: Json[] = [user('go')]
  ops.forEach((op, i) => {
    const id = `s${n}_${i}`
    entries.push(...asst(`m_${id}`, U(ctx, 0, 0, 0), use(`tu_${id}`, op.tool, op.input)), result(`tu_${id}`, op.out ?? 'ok', op.error ?? false))
    ctx += op.adds ?? 0
  })
  entries.push(...asst(`m_s${n}_end`, U(ctx, 0, 0, 0), { type: 'text', text: 'done' }))
  return parse(jsonl(inCwd(cwd, entries)))
}
