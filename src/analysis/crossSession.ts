// Cross-session repeat detection: which files, commands and edit → fail loops keep burning tokens
// across many sessions of the same project.
//
// Pure: no DOM, no Node APIs, so the web app and the CLI share it. Sessions are added one at a
// time (createCrossSessionAccumulator), so callers can parse a folder of large logs without
// holding every parsed session in memory. analyzeMultipleSessions() is the all-at-once form.
import { defaultPreset, estimateCost } from '../lib/cost'
import type { TraceSession, TraceStep } from '../parsers'

/** A file read in 2+ sessions, or costing more than this in total, is a recurring offender. */
export const READ_TOKENS_THRESHOLD = 30_000
/** A failing command run this many times in total (even in one session) is flagged. */
export const FAILURE_COUNT_THRESHOLD = 3
const RUN_TOOLS = new Set(['Bash', 'PowerShell'])

export type RecurringKind = 'read' | 'command' | 'thrash'

export interface SessionInfo {
  /** Position in report.sessions; items refer to sessions by this index. */
  index: number
  name: string
  startTs: number | null
  steps: number
  apiCalls: number
  peakTokens: number
  /** input + cache read + cache write over every API call. */
  tokensProcessed: number
  /** At the session model's API list price. */
  estCostUsd: number
  flags: number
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
  /** Context the matching tool results added (sum of their attributed Δ). */
  tokens: number
  /** One entry per affected session, most tokens first. */
  hits: SessionHit[]
  flagged: boolean
}

export interface CrossSessionReport {
  sessions: SessionInfo[]
  totals: { steps: number; apiCalls: number; tokensProcessed: number; estCostUsd: number }
  /** Flagged items of every kind, most cumulative tokens first. */
  offenders: RecurringItem[]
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
  hits: Map<number, SessionHit>
}

export interface CrossSessionAccumulator {
  /** Add one parsed session. Returns its index in the report. */
  add(session: TraceSession, name: string): number
  report(): CrossSessionReport
}

export function createCrossSessionAccumulator(): CrossSessionAccumulator {
  const sessions: SessionInfo[] = []
  const groups = new Map<string, Group>()

  const bump = (kind: RecurringKind, key: string, label: string, example: string, session: number, step: TraceStep, occurrences: number, tokens: number) => {
    const id = `${kind}\0${key}`
    let g = groups.get(id)
    if (!g) {
      g = { kind, key, label, example, occurrences: 0, loops: 0, tokens: 0, hits: new Map() }
      groups.set(id, g)
    }
    g.occurrences += occurrences
    g.tokens += tokens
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
    add(trace, name) {
      const index = sessions.length
      const s = trace.summary
      const firstTs = trace.steps.find((x) => x.timestamp)?.timestamp
      sessions.push({
        index,
        name,
        startTs: firstTs ? Date.parse(firstTs) || null : null,
        steps: s.steps,
        apiCalls: s.apiCalls,
        peakTokens: s.peakTokens,
        tokensProcessed: s.totalInput + s.totalCacheRead + s.totalCacheWrite,
        estCostUsd: estimateCost(trace, defaultPreset(s.model)).total,
        flags: trace.steps.reduce((n, x) => n + x.flags.length, 0),
        model: s.model,
      })

      const byIdx = new Map(trace.steps.map((x) => [x.idx, x]))
      for (const step of trace.steps) {
        if (step.kind !== 'tool_result') continue
        const input = step.input ?? {}

        // Repeated file reads. Each Read's result carries the context it added.
        if (step.tool === 'Read' && typeof input.file_path === 'string' && input.file_path) {
          const [key, label] = normalizePath(input.file_path, trace.cwd)
          bump('read', key, label, input.file_path, index, step, 1, step.attributed)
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
          tokens: g.tokens,
          hits,
          flagged,
        }
      })
      const of = (k: RecurringKind) => items.filter((i) => i.kind === k)
      const byTokens = (a: RecurringItem, b: RecurringItem) => b.tokens - a.tokens || b.sessionCount - a.sessionCount || b.occurrences - a.occurrences
      const byCount = (a: RecurringItem, b: RecurringItem) => b.occurrences - a.occurrences || b.sessionCount - a.sessionCount || b.tokens - a.tokens
      return {
        sessions: sessions.map((s) => ({ ...s })),
        totals: {
          steps: sessions.reduce((n, s) => n + s.steps, 0),
          apiCalls: sessions.reduce((n, s) => n + s.apiCalls, 0),
          tokensProcessed: sessions.reduce((n, s) => n + s.tokensProcessed, 0),
          estCostUsd: sessions.reduce((n, s) => n + s.estCostUsd, 0),
        },
        offenders: items.filter((i) => i.flagged).sort(byTokens),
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
