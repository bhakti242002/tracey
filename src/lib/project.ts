// Build a project (cross-session) view from many files in the browser. Each file is parsed, folded
// into the cross-session accumulator, and dropped; only the File handle is kept, so opening a
// session later re-reads it instead of holding every parsed session in memory.
import { createCrossSessionAccumulator, type CrossSessionReport } from '../analysis/crossSession'
import { MAX_TRACE_BYTES, parseTraceText } from '../parsers'
import { redactionHints, type RedactionHints } from './anonymize'

export const MAX_PROJECT_FILES = 400

export interface ProjectSession {
  name: string
  read: () => Promise<string>
}

export interface Project {
  report: CrossSessionReport
  /** Aligned with report.sessions. */
  sessions: ProjectSession[]
  /** Aligned with report.sessions, for one project-wide redaction map. */
  hints: RedactionHints[]
  /** Files that weren't sessions, with the reason. */
  skipped: { name: string; reason: string }[]
  /** Older files left out because of MAX_PROJECT_FILES. */
  omitted: number
  folderName: string | null
}

export async function buildProject(files: File[], folderName: string | null, onProgress?: (done: number, total: number) => void): Promise<Project> {
  // Oldest first (by last write), so session numbers follow the project's history.
  const sorted = [...files].sort((a, b) => a.lastModified - b.lastModified)
  const omitted = Math.max(sorted.length - MAX_PROJECT_FILES, 0)
  const chosen = sorted.slice(omitted)

  const acc = createCrossSessionAccumulator()
  const sessions: ProjectSession[] = []
  const hints: RedactionHints[] = []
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
    acc.add(r.session, file.name)
    hints.push(redactionHints(r.session))
    sessions.push({ name: file.name, read: () => file.text() })
  }
  onProgress?.(chosen.length, chosen.length)
  return { report: acc.report(), sessions, hints, skipped, omitted, folderName }
}
