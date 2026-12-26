// Pure bookkeeping for live tailing (`tracey --open`). The server streams appended JSONL lines with
// the byte range they cover; the client keeps each file's text and the byte offset it has reached,
// so a line is never applied twice and a missed range is noticed and fetched again.

export interface LiveFile {
  text: string
  /** Bytes of the file this text covers (always the end of a complete line). */
  offset: number
}

export type LiveFiles = Map<string, LiveFile>

export interface LinesEvent {
  file: string
  from: number
  to: number
  lines: string[]
}

export type ApplyResult = 'applied' | 'duplicate' | 'gap'

/**
 * Append an event's lines if it continues exactly where this file left off.
 * 'duplicate': already have those bytes (e.g. replayed after a reconnect); nothing changes.
 * 'gap': bytes are missing before this event; fetch from the file's offset instead.
 */
export function applyLines(files: LiveFiles, ev: LinesEvent): ApplyResult {
  const known = files.get(ev.file)?.offset ?? 0
  if (ev.to <= known) return 'duplicate'
  if (ev.from !== known) return 'gap'
  const prev = files.get(ev.file)?.text ?? ''
  files.set(ev.file, { text: prev + ev.lines.map((l) => l + '\n').join(''), offset: ev.to })
  return 'applied'
}

/** Append a fetched byte range ([from, to) of the file, as text). Same rules as applyLines. */
export function applyChunk(files: LiveFiles, file: string, from: number, to: number, text: string): ApplyResult {
  const have = files.get(file)
  const known = have?.offset ?? 0
  if (have && to <= known) return 'duplicate'
  if (from !== known) return 'gap'
  files.set(file, { text: (have?.text ?? '') + text, offset: to })
  return 'applied'
}

export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'offline'

export interface LiveSnapshot {
  mode: 'session' | 'project'
  root: string
  files: { file: string; offset: number }[]
}

export function isLiveSnapshot(v: unknown): v is LiveSnapshot {
  const s = v as LiveSnapshot
  return !!s && (s.mode === 'session' || s.mode === 'project') && typeof s.root === 'string' && Array.isArray(s.files)
}

/** What to fetch to catch up with a server snapshot (after connecting or reconnecting). */
export function planResync(files: LiveFiles, snap: LiveSnapshot): { fetch: { file: string; from: number }[]; drop: string[] } {
  const listed = new Set(snap.files.map((f) => f.file))
  const drop = [...files.keys()].filter((f) => !listed.has(f))
  const fetch: { file: string; from: number }[] = []
  for (const { file, offset } of snap.files) {
    const have = files.get(file)
    if (!have) fetch.push({ file, from: 0 })
    else if (offset < have.offset) fetch.push({ file, from: 0 }) // the file was truncated or replaced
    else if (offset > have.offset) fetch.push({ file, from: have.offset })
  }
  return { fetch, drop }
}
