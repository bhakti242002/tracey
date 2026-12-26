// Cross-session repeat detection: which files, commands and edit → fail loops keep burning tokens
// across many sessions of the same project.
//
// Pure: no DOM, no Node APIs, so the web app and the CLI share it. Sessions are added one at a
// time (createCrossSessionAccumulator), so callers can parse a folder of large logs without
// holding every parsed session in memory. analyzeMultipleSessions() is the all-at-once form.
import { defaultPreset, estimateCost } from '../lib/cost'
import { roast, type Verdict } from '../lib/roast'
import { FLAG_SEVERITY, parseTraceText, type FlagType, type ParseResult, type TraceSession, type TraceStep } from '../parsers'

/** A file read in 2+ sessions, or costing more than this in total, is a recurring offender. */
export const READ_TOKENS_THRESHOLD = 30_000
/** A failing command run this many times in total (even in one session) is flagged. */
export const FAILURE_COUNT_THRESHOLD = 3
const RUN_TOOLS = new Set(['Bash', 'PowerShell'])

export type RecurringKind = 'read' | 'command' | 'thrash'

export interface SessionInfo {
  /** Position in report.sessions; items refer to sessions by this index. */
  index: number
  /** The caller's id, else the agent's session id, else the name. */
  id: string
  /** analyzeCrossSession only: this session's position in the inputs array. */
  input?: number
  name: string
  startTs: number | null
  steps: number
  apiCalls: number
  peakTokens: number
  /** input + cache read + cache write over every API call. */
  tokensProcessed: number
  /** At the session model's API list price. */
  estCostUsd: number
  /** Total flags on the session's steps. */
  flags: number
  flagCounts: Record<FlagType, number>
  /** Every flag, in step order. */
  flagged: { stepIdx: number; type: FlagType; message: string }[]
  failedRuns: number
  wastedReads: number
  /** The receipt verdict, e.g. PANIC DEBUGGER. */
  archetype: Verdict
  model: string | null
}

export interface SessionHit {
  session: number
  /** The step to jump to: this item's first appearance in that session. */
  stepIdx: number
  occurrences: number
  tokens: number
}

export interface RecurringItem {
  kind: RecurringKind
  /** Normalised grouping key: a cwd-relative path or a normalised command. */
  key: string
  /** What to show: the key, with the session's own spelling. */
  label: string
  /** A raw value as it appeared in a log (full path or command), for redaction. */
  example: string
  /** Reads: Read calls. Commands: failed runs. Thrash: edit → failing-run cycles. */
  occurrences: number
  /** Thrash only: how many separate loops. */
  loops?: number
  sessionCount: number
  /** report.sessions[i].id for each affected session, in session order. */
  sessionIds: string[]
  /** Context the matching tool results added (sum of their attributed Δ). */
  tokens: number
  /** Reads only: the part of tokens spent on WASTED_READ re-reads. */
  wastedTokens: number
  /** One entry per affected session, most tokens first. */
  hits: SessionHit[]
  flagged: boolean
}

export interface CrossSessionReport {
  sessions: SessionInfo[]
  totals: {
    sessionCount: number
    steps: number
    apiCalls: number
    tokensProcessed: number
    estCostUsd: number
    failedRuns: number
    wastedReads: number
    thrashLoops: number
  }
  /** Flagged items of every kind, most cumulative tokens first. */
  offenders: RecurringItem[]
  /** Flagged file reads only (2+ sessions, or over READ_TOKENS_THRESHOLD), most tokens first. */
  recurringFiles: RecurringItem[]
  /** All grouped Read targets, most tokens first. */
  reads: RecurringItem[]
  /** All failing commands, most failures first. */
  failingCommands: RecurringItem[]
  /** All files that sat in a thrash loop, most cycles first. */
  thrash: RecurringItem[]
}

// ---- Normalisation -----------------------------------------------------------------------------

const slashes = (p: string) => p.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
const isWindowsPath = (p: string) => /^[A-Za-z]:\//.test(p)
const HOME_PREFIX = /^(?:[A-Za-z]:\/Users\/|\/Users\/|\/home\/)[^/]+/

/**
 * A path as a grouping key: forward slashes, relative to the session's working directory when it's
 * inside it (so the same file matches across sessions and across clones), home folder as ~, and
 * lowercase for Windows paths, which are case-insensitive. Returns [key, label].
 */
export function normalizePath(path: string, cwd: string | null): [string, string] {
  let p = slashes(path.trim())
  const root = cwd ? slashes(cwd).replace(/\/$/, '') : null
  const windows = isWindowsPath(p)
  if (root) {
    const under = windows ? p.toLowerCase().startsWith(root.toLowerCase() + '/') : p.startsWith(root + '/')
    if (under) p = p.slice(root.length + 1)
  }
  p = p.replace(HOME_PREFIX, '~').replace(/^\.\//, '')
  return [windows || /^[A-Za-z]:/.test(path) ? p.toLowerCase() : p, p]
}

/**
 * A command as a grouping key: whitespace collapsed, leading `cd … &&` dropped, the working
 * directory shown as `.`, and output plumbing (2>&1, | tail, | head) stripped, so
 * `cd /repo && npm test 2>&1 | tail -20` and `npm test` group together.
 */
export function normalizeCommand(command: string, cwd: string | null): string {
  let c = command.replace(/\s+/g, ' ').trim()
  for (;;) {
    const next = c.replace(/^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/, '')
    if (next === c) break
    c = next
  }
  if (cwd) {
    for (const root of new Set([cwd, slashes(cwd)])) {
      if (root.length > 1) c = c.split(root).join('.')
    }
  }
  for (;;) {
    const next = c
      .replace(/\s*\|\s*(?:tail|head)(?:\s+-n)?(?:\s+-?\d+)?\s*$/, '')
      .replace(/\s*2>&1\s*$/, '')
      .replace(/\s*;\s*echo\s+\S*\$\?\S*\s*$/, '')
    if (next === c) break
    c = next
  }
  return c.trim()
}

// ---- Aggregation -------------------------------------------------------------------------------

interface Group {
  kind: RecurringKind
  key: string
  label: string
  example: string
  occurrences: number
  loops: number
  tokens: number
  wastedTokens: number
  hits: Map<number, SessionHit>
}

export interface CrossSessionAccumulator {
  /** Add one parsed session. Returns its index in the report. */
  add(session: TraceSession, name: string, id?: string): number
  report(): CrossSessionReport
}

export function createCrossSessionAccumulator(): CrossSessionAccumulator {
  const sessions: SessionInfo[] = []
  const groups = new Map<string, Group>()

  const bump = (kind: RecurringKind, key: string, label: string, example: string, session: number, step: TraceStep, occurrences: number, tokens: number, wasted = 0) => {
    const id = `${kind}\0${key}`
    let g = groups.get(id)
    if (!g) {
      g = { kind, key, label, example, occurrences: 0, loops: 0, tokens: 0, wastedTokens: 0, hits: new Map() }
      groups.set(id, g)
    }
    g.occurrences += occurrences
    g.tokens += tokens
    g.wastedTokens += wasted
    const hit = g.hits.get(session)
    if (hit) {
      hit.occurrences += occurrences
      hit.tokens += tokens
    } else {
      g.hits.set(session, { session, stepIdx: step.idx, occurrences, tokens })
    }
    return g
  }

  return {
    add(trace, name, id) {
      const index = sessions.length
      const s = trace.summary
      const firstTs = trace.steps.find((x) => x.timestamp)?.timestamp
      const flagged = trace.steps.flatMap((x) => x.flags.map((f) => ({ stepIdx: x.idx, type: f.type, message: f.message })))
      const flagCounts = Object.fromEntries(FLAG_SEVERITY.map((t) => [t, flagged.filter((f) => f.type === t).length])) as Record<FlagType, number>
      sessions.push({
        index,
        id: id ?? trace.sessionId ?? name,
        name,
        startTs: firstTs ? Date.parse(firstTs) || null : null,
        steps: s.steps,
        apiCalls: s.apiCalls,
        peakTokens: s.peakTokens,
        tokensProcessed: s.totalInput + s.totalCacheRead + s.totalCacheWrite,
        estCostUsd: estimateCost(trace, defaultPreset(s.model)).total,
        flags: flagged.length,
        flagCounts,
        flagged,
        failedRuns: s.failedRuns,
        wastedReads: s.wastedReads,
        archetype: roast(s),
        model: s.model,
      })

      const byIdx = new Map(trace.steps.map((x) => [x.idx, x]))
      const useById = new Map(trace.steps.filter((x) => x.kind === 'tool_use' && x.toolUseId).map((x) => [x.toolUseId!, x]))
      for (const step of trace.steps) {
        if (step.kind !== 'tool_result') continue
        const input = step.input ?? {}

        // Repeated file reads. Each Read's result carries the context it added.
        if (step.tool === 'Read' && typeof input.file_path === 'string' && input.file_path) {
          const [key, label] = normalizePath(input.file_path, trace.cwd)
          // WASTED_READ sits on the Read call; the context it cost is on its result.
          const wasted = step.toolUseId && useById.get(step.toolUseId)?.flags.some((f) => f.type === 'WASTED_READ') ? step.attributed : 0
          bump('read', key, label, input.file_path, index, step, 1, step.attributed, wasted)
        }

        // Recurring command failures.
        if (step.isError && RUN_TOOLS.has(step.tool ?? '') && typeof input.command === 'string' && input.command.trim()) {
          const key = normalizeCommand(input.command, trace.cwd)
          if (key) bump('command', key, key, input.command, index, step, 1, step.attributed)
        }

        // Thrash loops, per file. Tokens are what the loop's failing runs added to context.
        for (const f of step.flags) {
          if (f.type !== 'THRASH_LOOP' || !f.file) continue
          const [key, label] = normalizePath(f.file, trace.cwd)
          const tokens = (f.steps ?? [step.idx]).reduce((n, i) => n + (byIdx.get(i)?.attributed ?? 0), 0)
          const loopStart = byIdx.get(f.steps?.[0] ?? step.idx) ?? step
          bump('thrash', key, label, f.file, index, loopStart, f.cycles ?? 2, tokens).loops++
        }
      }
      return index
    },

    report() {
      const items = [...groups.values()].map((g): RecurringItem => {
        const hits = [...g.hits.values()].sort((a, b) => b.tokens - a.tokens || b.occurrences - a.occurrences || a.session - b.session)
        const sessionCount = hits.length
        const flagged =
          g.kind === 'read'
            ? sessionCount >= 2 || g.tokens > READ_TOKENS_THRESHOLD
            : g.kind === 'command'
              ? sessionCount >= 2 || g.occurrences >= FAILURE_COUNT_THRESHOLD
              : sessionCount >= 2 || g.loops >= 2
        return {
          kind: g.kind,
          key: g.key,
          label: g.label,
          example: g.example,
          occurrences: g.occurrences,
          ...(g.kind === 'thrash' ? { loops: g.loops } : {}),
          sessionCount,
          sessionIds: [...g.hits.keys()].sort((x, y) => x - y).map((i) => sessions[i].id),
          tokens: g.tokens,
          wastedTokens: g.wastedTokens,
          hits,
          flagged,
        }
      })
      const of = (k: RecurringKind) => items.filter((i) => i.kind === k)
      const byTokens = (a: RecurringItem, b: RecurringItem) => b.tokens - a.tokens || b.sessionCount - a.sessionCount || b.occurrences - a.occurrences
      const byCount = (a: RecurringItem, b: RecurringItem) => b.occurrences - a.occurrences || b.sessionCount - a.sessionCount || b.tokens - a.tokens
      return {
        sessions: sessions.map((s) => ({ ...s, flagCounts: { ...s.flagCounts }, flagged: [...s.flagged] })),
        totals: {
          sessionCount: sessions.length,
          steps: sessions.reduce((n, s) => n + s.steps, 0),
          apiCalls: sessions.reduce((n, s) => n + s.apiCalls, 0),
          tokensProcessed: sessions.reduce((n, s) => n + s.tokensProcessed, 0),
          estCostUsd: sessions.reduce((n, s) => n + s.estCostUsd, 0),
          failedRuns: sessions.reduce((n, s) => n + s.failedRuns, 0),
          wastedReads: sessions.reduce((n, s) => n + s.wastedReads, 0),
          thrashLoops: sessions.reduce((n, s) => n + s.flagCounts.THRASH_LOOP, 0),
        },
        offenders: items.filter((i) => i.flagged).sort(byTokens),
        recurringFiles: of('read').filter((i) => i.flagged).sort(byTokens),
        reads: of('read').sort(byTokens),
        failingCommands: of('command').sort(byCount),
        thrash: of('thrash').sort(byCount),
      }
    },
  }
}

/** Aggregate repeats across sessions. `names[i]` labels `sessions[i]` (defaults to "Session i+1"). */
export function analyzeMultipleSessions(sessions: TraceSession[], names: string[] = []): CrossSessionReport {
  const acc = createCrossSessionAccumulator()
  sessions.forEach((s, i) => acc.add(s, names[i] ?? `Session ${i + 1}`))
  return acc.report()
}

// ---- Tolerant entry point ----------------------------------------------------------------------

/** One input to analyzeCrossSession: a parsed session, a parse result, or raw log text. */
export type CrossSessionInput =
  | TraceSession
  | { id?: string; name?: string; session?: TraceSession | ParseResult | null; text?: string }

export interface SkippedInput {
  /** Position in the inputs array. */
  input: number
  id: string
  reason: string
}

export type CrossSessionAnalysis = CrossSessionReport & { skipped: SkippedInput[] }

/** Loose structural check, so garbage from callers is skipped instead of crashing the aggregation. */
export function isTraceSession(v: unknown): v is TraceSession {
  if (!v || typeof v !== 'object') return false
  const s = v as Partial<TraceSession>
  return Array.isArray(s.steps) && !!s.summary && typeof s.summary === 'object' && typeof s.summary.steps === 'number' && Array.isArray(s.offenders)
}

/**
 * Aggregate any number of sessions without throwing. Each input may be a TraceSession, a
 * ParseResult, or raw JSONL text (parsed here); anything that isn't a valid session is reported in
 * `skipped` with a reason. Sessions are ordered oldest first by their first timestamp (sessions with
 * no timestamps go last, in input order), so report.sessions[i] and the S1, S2, … labels follow history.
 */
export function analyzeCrossSession(inputs: readonly CrossSessionInput[] | null | undefined): CrossSessionAnalysis {
  const skipped: SkippedInput[] = []
  const valid: { session: TraceSession; id: string | undefined; name: string; start: number | null; order: number }[] = []

  ;(Array.isArray(inputs) ? inputs : []).forEach((raw, i) => {
    const fallback = `input ${i + 1}`
    try {
      let session: TraceSession | null = null
      let id: string | undefined
      let name = fallback
      let reason = 'not a parsed session'
      if (isTraceSession(raw)) {
        session = raw
      } else if (raw && typeof raw === 'object') {
        const o = raw as { id?: unknown; name?: unknown; session?: unknown; text?: unknown }
        if (typeof o.id === 'string' && o.id) id = o.id
        if (typeof o.name === 'string' && o.name) name = o.name
        else if (id) name = id
        if (isTraceSession(o.session)) session = o.session
        else if (o.session && typeof o.session === 'object' && 'ok' in o.session) {
          const r = o.session as ParseResult
          if (r.ok && isTraceSession(r.session)) session = r.session
          else if (!r.ok) reason = r.reason
        } else if (typeof o.text === 'string') {
          const r = parseTraceText(o.text)
          if (r.ok) session = r.session
          else reason = r.reason
        }
      }
      if (!session) {
        skipped.push({ input: i, id: id ?? name, reason })
        return
      }
      const ts = session.steps.find((x) => x.timestamp)?.timestamp
      const start = ts ? Date.parse(ts) : NaN
      valid.push({ session, id, name, start: Number.isNaN(start) ? null : start, order: i })
    } catch (e) {
      skipped.push({ input: i, id: fallback, reason: `couldn’t be read: ${e instanceof Error ? e.message : String(e)}` })
    }
  })

  valid.sort((x, y) => (x.start ?? Infinity) - (y.start ?? Infinity) || x.order - y.order)
  const acc = createCrossSessionAccumulator()
  const added: number[] = []
  for (const v of valid) {
    try {
      acc.add(v.session, v.name, v.id)
      added.push(v.order)
    } catch (e) {
      skipped.push({ input: v.order, id: v.id ?? v.name, reason: `couldn’t be analysed: ${e instanceof Error ? e.message : String(e)}` })
    }
  }
  const report = acc.report()
  report.sessions.forEach((s, k) => (s.input = added[k]))
  return { ...report, skipped }
}
