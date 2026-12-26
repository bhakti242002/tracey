// Build a project (cross-session) view from many files in the browser: parse each file on its own,
// keep the valid sessions, and summarise them with analyzeCrossSession, which orders them oldest
// first by their own timestamps.
import { analyzeCrossSession, type CrossSessionAnalysis } from '../analysis/crossSession'
import { MAX_TRACE_BYTES, parseTraceText, type ParseResult, type TraceSession } from '../parsers'
import { redactionHints, type RedactionHints } from './anonymize'

export const MAX_PROJECT_FILES = 400
/** Parsed sessions stay in memory, so stop adding files past this much log text. */
export const MAX_PROJECT_BYTES = 300 * 1024 * 1024

export interface ProjectSession {
  name: string
  trace: TraceSession
  /** The original text, re-read on demand (for "Copy current JSONL"). */
  read: () => Promise<string>
}

export interface Project {
  report: CrossSessionAnalysis
  /** Aligned with report.sessions: oldest first. */
  sessions: ProjectSession[]
  /** Aligned with report.sessions, for one project-wide redaction map. */
  hints: RedactionHints[]
  /** Files that weren't sessions, with the reason. */
  skipped: { name: string; reason: string }[]
  /** Older files left out because of MAX_PROJECT_FILES or MAX_PROJECT_BYTES. */
  omitted: number
  folderName: string | null
}

const SYSTEM_FILES = new Set(['thumbs.db', 'desktop.ini', 'icon\r'])

/** OS clutter (.DS_Store, ._resource forks, Thumbs.db, other dotfiles): never a session, so ignored silently. */
export function isHiddenOrSystemFile(name: string): boolean {
  return name.startsWith('.') || SYSTEM_FILES.has(name.toLowerCase())
}

export async function buildProject(files: File[], folderName: string | null, onProgress?: (done: number, total: number) => void): Promise<Project> {
  // Newest files win when there are too many; analyzeCrossSession then orders by session timestamps.
  const newestFirst = files.filter((f) => !isHiddenOrSystemFile(f.name)).sort((a, b) => b.lastModified - a.lastModified)
  const chosen: File[] = []
  let bytes = 0
  for (const f of newestFirst) {
    if (chosen.length >= MAX_PROJECT_FILES || (chosen.length > 0 && bytes + f.size > MAX_PROJECT_BYTES)) break
    chosen.push(f)
    bytes += f.size
  }
  const omitted = newestFirst.length - chosen.length

  const parsed: ProjectSession[] = []
  const skipped: Project['skipped'] = []
  for (let i = 0; i < chosen.length; i++) {
    const file = chosen[i]
    onProgress?.(i, chosen.length)
    // Let the progress paint between files.
    await new Promise((r) => setTimeout(r, 0))
    if (file.size > MAX_TRACE_BYTES) {
      skipped.push({ name: file.name, reason: `${Math.round(file.size / 1024 / 1024)} MB, over the size limit` })
      continue
    }
    let text: string
    try {
      text = await file.text()
    } catch {
      skipped.push({ name: file.name, reason: 'the browser couldn’t read it' })
      continue
    }
    const r = parseTraceText(text)
    if (!r.ok) {
      skipped.push({ name: file.name, reason: r.reason })
      continue
    }
    parsed.push({ name: file.name, trace: r.session, read: () => file.text() })
  }
  onProgress?.(chosen.length, chosen.length)
  return assembleProject(parsed, skipped, omitted, folderName)
}

/** Summarise parsed sessions across each other; the result lists them oldest first. */
function assembleProject(parsed: ProjectSession[], skipped: Project['skipped'], omitted: number, folderName: string | null): Project {
  const report = analyzeCrossSession(parsed.map((p) => ({ name: p.name, session: p.trace })))
  for (const s of report.skipped) skipped.push({ name: parsed[s.input]?.name ?? s.id, reason: s.reason })
  const sessions = report.sessions.map((s) => parsed[s.input!])
  return { report, sessions, hints: sessions.map((s) => redactionHints(s.trace)), skipped, omitted, folderName }
}

/** Parse results by file name, reused while a file's text is unchanged (live updates touch one file at a time). */
export type ParseCache = Map<string, { text: string; result: ParseResult }>

/** Build a project from file texts already in memory (live tailing from `tracey --open`). */
export function projectFromTexts(files: { name: string; text: string }[], folderName: string | null, cache: ParseCache = new Map()): Project {
  const parsed: ProjectSession[] = []
  const skipped: Project['skipped'] = []
  const names = new Set(files.map((f) => f.name))
  for (const name of cache.keys()) if (!names.has(name)) cache.delete(name)
  for (const { name, text } of files) {
    // OS clutter, and files that exist but have no lines yet (a session just starting), are left out quietly.
    if (isHiddenOrSystemFile(name.split('/').pop() ?? name) || !text.trim()) continue
    let hit = cache.get(name)
    if (!hit || hit.text !== text) {
      hit = { text, result: parseTraceText(text) }
      cache.set(name, hit)
    }
    const r = hit.result
    if (!r.ok) skipped.push({ name, reason: r.reason })
    else parsed.push({ name, trace: r.session, read: async () => text })
  }
  return assembleProject(parsed, skipped, 0, folderName)
}
