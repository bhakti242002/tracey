// Tracey's normalised trace schema. Each agent adapter (Claude Code, OpenCode, ...) turns its own
// log format into AdapterOutput; analyze() then derives deltas, offenders and flags the same way
// for every agent, so the UI only ever sees a TraceSession.

export type AgentId = 'claude-code' | 'opencode'

export type StepKind = 'prompt' | 'reply' | 'thinking' | 'tool_use' | 'tool_result'

/** Context size of one API call. total = input + cacheRead + cacheWrite. */
export interface Tokens {
  input: number
  cacheRead: number
  cacheWrite: number
  total: number
}

/** Billable usage of one API call, counted once per call id. */
export interface CallUsage {
  input: number
  cacheRead: number
  cacheWrite5m: number
  cacheWrite1h: number
  output: number
}

export type FlagType = 'THRASH_LOOP' | 'FAILED_RUN' | 'WASTED_READ' | 'CONTEXT_BLOAT'

/** Most severe first; a step's primary flag is the first of its flags in this order. */
export const FLAG_SEVERITY: FlagType[] = ['THRASH_LOOP', 'FAILED_RUN', 'WASTED_READ', 'CONTEXT_BLOAT']

export interface OopsFlag {
  type: FlagType
  message: string
  /** WASTED_READ: the step that already read this file and range. */
  firstStep?: number
  /** WASTED_READ / THRASH_LOOP: the file involved. */
  file?: string
  /** THRASH_LOOP: how many edit → failing-run cycles in a row. */
  cycles?: number
  /** THRASH_LOOP: the failing-run result steps that make up the loop, in order. */
  steps?: number[]
  /** CONTEXT_BLOAT: tokens this output added to context. */
  tokens?: number
}

export interface TraceStep {
  /** 1-based position among all meaningful steps. */
  idx: number
  kind: StepKind
  label: string
  /** Tool name for tool_use / tool_result steps. */
  tool?: string
  /** Links a tool_use to its tool_result. */
  toolUseId?: string
  /** The API call this step came from; for a tool_result, the call that issued the tool. */
  callId?: string
  detail: string
  /** Tool input: of this call for tool_use, of the call being answered for tool_result. */
  input?: Record<string, any>
  /** The raw content block, pretty-printed, for the "Show raw JSON" view. */
  raw: string
  /** tool_result only. */
  isError?: boolean
  /** Context of the API call that produced this step (assistant steps only). */
  tokens: Tokens | null
  /**
   * Change in total context versus the previous API call, on the first step of each call
   * (the first call's delta is its whole context: the baseline). null on every other step.
   */
  delta: number | null
  /** Context tokens this step added (tool results and prompts), credited from the next call's delta. */
  attributed: number
  flags: OopsFlag[]
  /** The most severe of `flags`, or null. */
  oops: OopsFlag | null
  timestamp?: string
}

export interface ContextOffender {
  /** The step whose content entered context (a tool_result or prompt). */
  stepIdx: number
  /** For tool results: the tool_use that asked for it. */
  toolUseStep: number | null
  /** e.g. "Bash: npm test", "Read: package-lock.json". */
  label: string
  tool: string | null
  tokens: number
  /** tokens / peak context, 0–1. */
  shareOfPeak: number
}

export interface SessionSummary {
  steps: number
  toolCalls: number
  apiCalls: number
  peakTokens: number
  peakStep: number | null
  totalInput: number
  totalCacheRead: number
  totalCacheWrite: number
  totalOutput: number
  /** Share of all context tokens served from the prompt cache, 0–1. */
  cacheHitRatio: number
  wastedReads: number
  failedRuns: number
  thrashLoops: number
  contextBloats: number
  durationMs: number | null
  model: string | null
}

export interface TraceSession {
  agent: AgentId
  /** The agent's own session id, when the log records it (Claude Code: sessionId). */
  sessionId: string | null
  steps: TraceStep[]
  calls: Map<string, CallUsage>
  /** The session's working directory, when the log records it. */
  cwd: string | null
  summary: SessionSummary
  /** Biggest context contributors, largest first (up to 3). */
  offenders: ContextOffender[]
  /** Input lines that weren't valid JSON. */
  skippedLines: number
}

export type ParseResult = { ok: true; session: TraceSession } | { ok: false; reason: string }

/** One agent's log format. Adapters must not throw: bad input returns { ok: false, reason }. */
export interface TraceAdapter {
  id: AgentId
  name: string
  /** Cheap sniff: does this text look like this agent's format? */
  detect(text: string): boolean
  parse(text: string): ParseResult
}

/** What an adapter extracts, before analysis. Steps are in log order. */
export interface AdapterOutput {
  steps: RawStep[]
  calls: Map<string, CallUsage>
  /** Context size per call id, in the order the calls happened. */
  callTokens: Map<string, Tokens>
  cwd: string | null
  sessionId: string | null
  model: string | null
  firstTs: number | null
  lastTs: number | null
}

export type RawStep = Omit<TraceStep, 'idx' | 'delta' | 'attributed' | 'flags' | 'oops'> & {
  /** Size of the content this step adds to context (characters), for splitting a delta between parallel results. */
  size: number
}
