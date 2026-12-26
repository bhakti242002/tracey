// Agent-independent analysis: context deltas, attribution, offenders and oops flags.
import {
  FLAG_SEVERITY,
  type AdapterOutput,
  type AgentId,
  type ContextOffender,
  type OopsFlag,
  type TraceSession,
  type TraceStep,
} from './types'

/** A single output adding more than this many tokens is CONTEXT_BLOAT... */
export const BLOAT_TOKENS = 5_000
/** ...as is one adding more than this share of peak context (and at least BLOAT_MIN_TOKENS). */
export const BLOAT_SHARE_OF_PEAK = 0.25
export const BLOAT_MIN_TOKENS = 1_000

const MUTATING_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const RUN_TOOLS = new Set(['Bash', 'PowerShell'])

const normPath = (p: string) => p.replace(/\\/g, '/')
const basename = (p: string) => normPath(p).split('/').filter(Boolean).pop() ?? p
const filePathOf = (input: Record<string, any> | undefined): string | null => {
  const p = input?.file_path ?? input?.notebook_path
  return typeof p === 'string' && p ? normPath(p) : null
}

function oneLine(s: string, n: number) {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

/** "Bash: npm test", "Read: package-lock.json", "Grep: TODO", or the bare tool name. */
export function toolCallLabel(tool: string | undefined, input: Record<string, any> | undefined): string {
  if (!tool) return 'Tool call'
  const path = filePathOf(input)
  if (path) return `${tool}: ${basename(path)}`
  if (typeof input?.command === 'string') return `${tool}: ${oneLine(input.command, 48)}`
  if (typeof input?.skill === 'string') return `${tool}: ${oneLine(input.skill, 40)}`
  if (typeof input?.pattern === 'string') return `${tool}: ${oneLine(input.pattern, 40)}`
  if (typeof input?.url === 'string') return `${tool}: ${oneLine(input.url, 48)}`
  if (typeof input?.query === 'string') return `${tool}: ${oneLine(input.query, 40)}`
  if (typeof input?.description === 'string') return `${tool}: ${oneLine(input.description, 40)}`
  return tool
}

const fmt = (n: number) => n.toLocaleString('en-US')

export function analyze(out: AdapterOutput, agent: AgentId, skippedLines: number): TraceSession {
  const steps: TraceStep[] = out.steps.map(({ size: _size, ...s }, i) => ({ ...s, idx: i + 1, delta: null, attributed: 0, flags: [], oops: null }))
  const sizes = out.steps.map((s) => s.size)

  const resultFor = new Map<string, TraceStep>() // tool_use id -> its tool_result step
  const useFor = new Map<string, TraceStep>() // tool_use id -> the tool_use step
  for (const s of steps) {
    if (!s.toolUseId) continue
    if (s.kind === 'tool_result') resultFor.set(s.toolUseId, s)
    else if (s.kind === 'tool_use') useFor.set(s.toolUseId, s)
  }

  // ---- Context deltas and attribution -------------------------------------------------------
  // Each call's first and last step position. Calls are ordered by first appearance.
  const span = new Map<string, { first: number; last: number }>()
  steps.forEach((s, i) => {
    if (!s.tokens || !s.callId) return
    const sp = span.get(s.callId)
    if (sp) sp.last = i
    else span.set(s.callId, { first: i, last: i })
  })
  const order = [...span.keys()]
  let peakTokens = 0
  let peakStep: number | null = null
  order.forEach((id, k) => {
    const t = out.callTokens.get(id)!
    const { first } = span.get(id)!
    if (t.total > peakTokens) {
      peakTokens = t.total
      peakStep = steps[first].idx
    }
    if (k === 0) {
      steps[first].delta = t.total // baseline: system prompt, tools and the first prompt
      return
    }
    const prevId = order[k - 1]
    const prev = out.callTokens.get(prevId)!
    const delta = t.total - prev.total
    steps[first].delta = delta
    // What entered context between the two calls: the previous call's own output, then the
    // tool results and prompts logged after it. Credit the remainder to those steps, by size.
    const credit = Math.max(delta - (out.calls.get(prevId)?.output ?? 0), 0)
    const between: number[] = []
    for (let i = span.get(prevId)!.last + 1; i < first; i++) {
      if (steps[i].kind === 'tool_result' || steps[i].kind === 'prompt') between.push(i)
    }
    const totalSize = between.reduce((n, i) => n + Math.max(sizes[i], 1), 0)
    let given = 0
    between.forEach((i, j) => {
      // Round, giving the remainder to the last step, so credits sum exactly to the delta.
      const share = j === between.length - 1 ? credit - given : Math.round((credit * Math.max(sizes[i], 1)) / totalSize)
      steps[i].attributed = share
      given += share
    })
  })

  // ---- Flags ---------------------------------------------------------------------------------
  const flag = (s: TraceStep, f: OopsFlag) => s.flags.push(f)

  // FAILED_RUN: any tool result marked as an error.
  for (const s of steps) {
    if (s.kind === 'tool_result' && s.isError) flag(s, { type: 'FAILED_RUN', message: `${s.tool ?? 'Tool'} returned an error` })
  }

  // WASTED_READ: same file and line range read again with no edit to that file in between.
  // A read that itself failed doesn't count as having read the file.
  const lastRead = new Map<string, number>() // "path\0offset:limit" -> step idx
  for (const s of steps) {
    if (s.kind !== 'tool_use') continue
    const path = filePathOf(s.input)
    if (!path) continue
    if (MUTATING_TOOLS.has(s.tool ?? '')) {
      for (const key of [...lastRead.keys()]) if (key.startsWith(`${path}\0`)) lastRead.delete(key)
    } else if (s.tool === 'Read') {
      const key = `${path}\0${s.input?.offset ?? ''}:${s.input?.limit ?? ''}`
      const first = lastRead.get(key)
      if (first !== undefined) {
        flag(s, { type: 'WASTED_READ', message: `Read ${basename(path)} again with no edit since step ${first}`, firstStep: first, file: path })
      } else if (!(s.toolUseId && resultFor.get(s.toolUseId)?.isError)) {
        lastRead.set(key, s.idx)
      }
    }
  }

  // THRASH_LOOP: Edit(X) → failing run → Edit(X) → failing run, two or more cycles in a row.
  // Reads and searches in between don't break the loop; a passing run or an edit to another file does.
  let loopFile: string | null = null
  let cycles = 0
  let editPending = false
  let loopFlag: OopsFlag | null = null
  let loopSteps: number[] = [] // the failing-run results in the current streak
  for (const s of steps) {
    if (s.kind !== 'tool_use') continue
    if (MUTATING_TOOLS.has(s.tool ?? '')) {
      const path = filePathOf(s.input)
      if (path !== loopFile) {
        loopFile = path
        cycles = 0
        loopFlag = null
        loopSteps = []
      }
      editPending = true
    } else if (RUN_TOOLS.has(s.tool ?? '')) {
      const result = s.toolUseId ? resultFor.get(s.toolUseId) : undefined
      // A failing re-run with no edit since the last one isn't a new cycle; it doesn't end the loop either.
      if (!editPending && result?.isError) continue
      editPending = false
      if (result?.isError) {
        cycles++
        loopSteps.push(result.idx)
        const message = `Thrash loop on ${basename(loopFile ?? 'a file')}: ${cycles} edit → failing run cycles in a row`
        if (cycles >= 2 && !loopFlag) {
          loopFlag = { type: 'THRASH_LOOP', message, file: loopFile ?? undefined, cycles, steps: loopSteps }
          flag(result, loopFlag)
        } else if (loopFlag) {
          loopFlag.cycles = cycles
          loopFlag.message = message
        }
      } else {
        loopFile = null
        cycles = 0
        loopFlag = null
        loopSteps = []
      }
    }
  }

  // CONTEXT_BLOAT: one output that grew the context by a lot.
  for (const s of steps) {
    if (s.kind !== 'tool_result') continue
    const big = s.attributed > BLOAT_TOKENS || (s.attributed > BLOAT_SHARE_OF_PEAK * peakTokens && s.attributed > BLOAT_MIN_TOKENS)
    if (big) {
      const label = toolCallLabel(s.tool, s.input)
      flag(s, { type: 'CONTEXT_BLOAT', message: `${label} added ${fmt(s.attributed)} tokens to context`, tokens: s.attributed })
    }
  }

  for (const s of steps) {
    s.flags.sort((a, b) => FLAG_SEVERITY.indexOf(a.type) - FLAG_SEVERITY.indexOf(b.type))
    s.oops = s.flags[0] ?? null
  }

  // ---- Offenders -----------------------------------------------------------------------------
  const offenders: ContextOffender[] = steps
    .filter((s) => s.attributed > 0)
    .sort((a, b) => b.attributed - a.attributed)
    .slice(0, 3)
    .map((s) => ({
      stepIdx: s.idx,
      toolUseStep: s.toolUseId ? (useFor.get(s.toolUseId)?.idx ?? null) : null,
      label: s.kind === 'prompt' ? `Your prompt: ${oneLine(s.detail, 36)}` : toolCallLabel(s.tool, s.input),
      tool: s.tool ?? null,
      tokens: s.attributed,
      shareOfPeak: peakTokens ? s.attributed / peakTokens : 0,
    }))

  // ---- Summary -------------------------------------------------------------------------------
  let totalInput = 0
  let totalCacheRead = 0
  let totalCacheWrite = 0
  let totalOutput = 0
  for (const [id, t] of out.callTokens) {
    totalInput += t.input
    totalCacheRead += t.cacheRead
    totalCacheWrite += t.cacheWrite
    totalOutput += out.calls.get(id)?.output ?? 0
  }
  const grand = totalInput + totalCacheRead + totalCacheWrite
  const count = (type: OopsFlag['type']) => steps.reduce((n, s) => n + s.flags.filter((f) => f.type === type).length, 0)

  return {
    agent,
    sessionId: out.sessionId,
    steps,
    calls: out.calls,
    cwd: out.cwd,
    offenders,
    skippedLines,
    summary: {
      steps: steps.length,
      toolCalls: steps.filter((s) => s.kind === 'tool_use').length,
      apiCalls: out.callTokens.size,
      peakTokens,
      peakStep,
      totalInput,
      totalCacheRead,
      totalCacheWrite,
      totalOutput,
      cacheHitRatio: grand ? totalCacheRead / grand : 0,
      wastedReads: count('WASTED_READ'),
      failedRuns: count('FAILED_RUN'),
      thrashLoops: count('THRASH_LOOP'),
      contextBloats: count('CONTEXT_BLOAT'),
      durationMs: out.firstTs !== null && out.lastTs !== null ? out.lastTs - out.firstTs : null,
      model: out.model,
    },
  }
}
