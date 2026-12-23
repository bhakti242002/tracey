// Plain-English, one-line summaries of steps, and how each step maps onto the Agent Room.
import type { TraceStep } from '../parsers'

export type Station = 'shelf' | 'workbench' | 'terminal' | 'chat'
export type Mood = 'idle' | 'working' | 'listening' | 'thinking' | 'talking' | 'happy' | 'dizzy' | 'alarmed' | 'presenting'

const SHELF = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead'])
const WORKBENCH = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'TodoWrite'])
const TERMINAL = new Set(['Bash', 'PowerShell', 'BashOutput', 'KillShell', 'WebFetch', 'WebSearch'])

export function stationFor(step: TraceStep | null): Station {
  if (!step || !step.tool) return 'chat'
  if (SHELF.has(step.tool)) return 'shelf'
  if (TERMINAL.has(step.tool)) return 'terminal'
  if (WORKBENCH.has(step.tool)) return 'workbench'
  return 'workbench'
}

export function moodFor(step: TraceStep | null): Mood {
  if (!step) return 'idle'
  switch (step.kind) {
    case 'prompt':
      return 'listening'
    case 'thinking':
      return 'thinking'
    case 'reply':
      return 'talking'
    case 'tool_use':
      return step.oops?.type === 'WASTED_READ' ? 'dizzy' : 'working'
    case 'tool_result':
      if (step.isError) return 'alarmed'
      return step.oops?.type === 'CONTEXT_BLOAT' ? 'dizzy' : 'happy'
  }
}

/** What the robot says out loud, if anything. */
export function bubbleFor(step: TraceStep | null): { text: string; tone: 'agent' | 'thought' | 'oops' } | null {
  if (!step) return { text: 'Give me a session to replay.', tone: 'agent' }
  if (step.oops?.type === 'THRASH_LOOP') return { text: 'Same fix, same failure. I’m going in circles.', tone: 'oops' }
  if (step.oops?.type === 'WASTED_READ') return { text: 'Wait, didn’t I just read this?', tone: 'oops' }
  if (step.oops?.type === 'FAILED_RUN') return { text: 'Uh-oh. That broke.', tone: 'oops' }
  if (step.oops?.type === 'CONTEXT_BLOAT') return { text: 'Whoa, that’s a lot to remember.', tone: 'oops' }
  if (step.kind === 'reply') return { text: short(step.detail, 110), tone: 'agent' }
  if (step.kind === 'thinking') return { text: short(step.detail, 100), tone: 'thought' }
  return null
}

const basename = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p

/** Collapse whitespace and cut to at most n characters, at a word boundary where possible. */
export function short(s: string, n = 90): string {
  const one = s.replace(/\s+/g, ' ').trim()
  if (one.length <= n) return one
  const cut = one.slice(0, n - 1)
  const space = cut.lastIndexOf(' ')
  // Only fall back to a mid-word cut for one very long token (a path or URL).
  const head = space > n * 0.5 ? cut.slice(0, space) : cut
  return `${head.replace(/[\s,;:.\-–—(]+$/, '')}…`
}

const lineCount = (s: unknown) => (typeof s === 'string' && s ? s.split('\n').length : 0)
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : /(ch|sh|s|x)$/.test(word) ? 'es' : 's'}`

/** The most telling line of an error: the first one that names an error, else the first line. */
function errorLine(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  return lines.find((l) => /error|fail|exception|denied|not found|expected|cannot|unable/i.test(l)) ?? lines[0] ?? 'no output'
}

function lastLine(text: string): string | null {
  // Skip the harness note Claude Code appends after commands that cd elsewhere.
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !/^Shell cwd was reset/.test(l))
  return lines.length ? lines[lines.length - 1] : null
}

function describeCall(tool: string, input: Record<string, any>): string {
  const path = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : null
  switch (tool) {
    case 'Read':
      return `Opens ${path ? basename(path) : 'a file'} to read it`
    case 'Edit': {
      const from = lineCount(input.old_string)
      const to = lineCount(input.new_string)
      return `Edits ${path ? basename(path) : 'a file'}, replacing ${plural(from, 'line')} with ${to}`
    }
    case 'MultiEdit':
      return `Makes ${plural(input.edits?.length ?? 0, 'edit')} to ${path ? basename(path) : 'a file'}`
    case 'Write':
      return `Writes ${path ?? 'a file'} (${plural(lineCount(input.content), 'line')})`
    case 'NotebookEdit':
      return `Edits a cell in ${path ? basename(path) : 'a notebook'}`
    case 'Bash':
    case 'PowerShell': {
      const cmd = short(String(input.command ?? ''), 70)
      return input.description ? `${input.description}: \`${cmd}\`` : `Runs \`${cmd}\``
    }
    case 'Grep':
      return `Searches ${input.path ?? 'the project'} for “${short(String(input.pattern ?? ''), 40)}”`
    case 'Glob':
      return `Looks for files matching ${input.pattern ?? '…'}`
    case 'WebFetch':
      return `Fetches ${input.url ?? 'a web page'}`
    case 'WebSearch':
      return `Searches the web for “${short(String(input.query ?? ''), 50)}”`
    case 'TodoWrite':
      return `Updates its to-do list (${plural(input.todos?.length ?? 0, 'item')})`
    case 'Task':
    case 'Agent':
      return `Hands a task to a helper agent: ${short(String(input.description ?? input.prompt ?? ''), 60)}`
    default:
      return `Uses the ${tool} tool`
  }
}

function describeResult(step: TraceStep): string {
  const tool = step.tool ?? 'tool'
  const out = step.detail
  if (step.isError) return `${tool} failed: ${short(errorLine(out), 100)}`
  const path = step.input?.file_path as string | undefined
  switch (tool) {
    case 'Read':
      return `Got ${plural(lineCount(out), 'line')} back${path ? ` from ${basename(path)}` : ''}`
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return `Saved ${path ? basename(path) : 'the file'}`
    case 'Bash':
    case 'PowerShell': {
      const last = lastLine(out)
      return last ? `Command finished: ${short(last, 90)}` : 'Command finished with no output'
    }
    case 'Grep':
    case 'Glob': {
      const n = out.trim() ? lineCount(out.trim()) : 0
      return n ? `Found ${plural(n, 'match')}` : 'Found nothing'
    }
    default:
      return `${tool} returned ${plural(lineCount(out), 'line')}`
  }
}

export function describe(step: TraceStep): string {
  switch (step.kind) {
    case 'prompt':
      return `You asked: “${short(step.detail, 140)}”`
    case 'reply':
      return `The agent replies: “${short(step.detail, 140)}”`
    case 'thinking':
      return `The agent thinks it over: “${short(step.detail, 130)}”`
    case 'tool_use': {
      if (step.oops?.type === 'WASTED_READ') {
        const p = step.input?.file_path as string
        return `Reads ${basename(p)} again, with no edit to it since step ${step.oops.firstStep}`
      }
      return describeCall(step.tool ?? 'tool', step.input ?? {})
    }
    case 'tool_result':
      return describeResult(step)
  }
}
