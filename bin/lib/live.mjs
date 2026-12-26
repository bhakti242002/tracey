// Live tailing for `tracey --open`: watch a session file (or a project folder) and stream newly
// appended JSONL lines to the web app over Server-Sent Events.
//
// Offsets are bytes and always sit just past the last complete line, so an unfinished trailing
// line is never sent: its bytes are simply read again once the newline arrives. Every event
// carries the byte range it covers (from, to), which lets the client drop duplicates and detect
// gaps after a reconnect. Plain Node: no dependencies, no build step needed.

import { watch } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

const NL = 0x0a
const MAX_DEPTH = 3

/** Byte length of the complete lines in buf (up to and including its last newline). */
function completeLength(buf) {
  const i = buf.lastIndexOf(NL)
  return i === -1 ? 0 : i + 1
}

async function readRange(path, from, to) {
  if (to <= from) return Buffer.alloc(0)
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.alloc(to - from)
    const { bytesRead } = await fh.read(buf, 0, buf.length, from)
    return buf.subarray(0, bytesRead)
  } finally {
    await fh.close()
  }
}

async function listJsonl(dir, depth = 0, out = []) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p)
    else if (e.isDirectory() && depth < MAX_DEPTH) await listJsonl(p, depth + 1, out)
  }
  return out
}

/** Split complete JSONL bytes into lines, parse each safely, and summarise. */
export function splitLines(buf) {
  const lines = []
  let invalid = 0
  const types = {}
  for (const raw of buf.toString('utf8').split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (!line.trim()) continue
    lines.push(line)
    try {
      const v = JSON.parse(line)
      const t = v && typeof v === 'object' && typeof v.type === 'string' ? v.type : 'other'
      types[t] = (types[t] ?? 0) + 1
    } catch {
      invalid++
    }
  }
  return { lines, invalid, types }
}

/**
 * @param {object} o
 * @param {string} o.target  a .jsonl file or a folder of them
 * @param {number} [o.heartbeatMs]  SSE comment ping interval
 * @param {number} [o.debounceMs]  coalesce bursts of fs.watch events per file
 * @param {number} [o.pollMs]  safety re-check of tracked files, for filesystems where fs.watch misses events (0 = off)
 */
export async function createLiveHub({ target, heartbeatMs = 15_000, debounceMs = 50, pollMs = 2_000 }) {
  target = resolve(target)
  const isDir = (await stat(target)).isDirectory()
  const root = isDir ? target : dirname(target)
  /** Per-file byte offset: end of the last complete line already read. Keyed by absolute path. */
  const offsets = new Map()
  const clients = new Set()
  const timers = new Map()
  const busy = new Map() // path -> 'running' | 'again'
  let closed = false

  const nameOf = (path) => relative(root, path).split(sep).join('/')
  const pathOf = (name) => {
    for (const p of offsets.keys()) if (nameOf(p) === name) return p
    return null
  }
  const wanted = (path) => (isDir ? path.endsWith('.jsonl') && path.startsWith(root + sep) && relative(root, path).split(sep).length - 1 <= MAX_DEPTH : path === target)

  function send(res, event, data) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  function broadcast(event, data) {
    for (const res of clients) send(res, event, data)
  }

  async function track(path) {
    try {
      const buf = await readRange(path, 0, (await stat(path)).size)
      offsets.set(path, completeLength(buf))
    } catch {
      offsets.delete(path)
    }
  }

  // Start at the end of what's already there: clients fetch existing content over HTTP.
  for (const p of isDir ? await listJsonl(target) : [target]) await track(p)

  /** Read whatever was appended to path since its offset and broadcast the complete lines. */
  async function poll(path) {
    if (busy.get(path)) {
      busy.set(path, 'again')
      return
    }
    busy.set(path, 'running')
    try {
      do {
        busy.set(path, 'running')
        await pollOnce(path)
      } while (busy.get(path) === 'again' && !closed)
    } finally {
      busy.delete(path)
    }
  }

  async function pollOnce(path) {
    let size
    try {
      size = (await stat(path)).size
    } catch {
      if (offsets.delete(path)) broadcast('session-removed', { file: nameOf(path) })
      return
    }
    const file = nameOf(path)
    if (!offsets.has(path)) {
      offsets.set(path, 0)
      broadcast('session-added', { file })
    }
    let offset = offsets.get(path)
    if (size < offset) {
      // Truncated or replaced: start again from the top.
      offset = 0
      offsets.set(path, 0)
      broadcast('session-reset', { file })
    }
    if (size === offset) return
    const buf = await readRange(path, offset, size)
    const n = completeLength(buf)
    if (!n) return // only an unfinished line so far; read it again when its newline arrives
    const { lines, invalid, types } = splitLines(buf.subarray(0, n))
    offsets.set(path, offset + n)
    if (lines.length) broadcast('session-lines', { file, from: offset, to: offset + n, lines, invalid, types })
  }

  function schedule(path) {
    if (closed || !wanted(path)) return
    clearTimeout(timers.get(path))
    timers.set(
      path,
      setTimeout(() => {
        timers.delete(path)
        void poll(path)
      }, debounceMs),
    )
  }

  // Watch the folder (recursively) in folder mode; in file mode watch its parent folder, which
  // keeps working when the file is replaced or rotated rather than appended to.
  const watcher = watch(root, { recursive: isDir }, (_event, filename) => {
    if (filename) schedule(join(root, filename.toString()))
    else for (const p of offsets.keys()) schedule(p)
  })
  watcher.on('error', () => {})

  const heartbeat = setInterval(() => {
    for (const res of clients) res.write(': ping\n\n')
  }, heartbeatMs)
  const safety = pollMs ? setInterval(() => offsets.forEach((_o, p) => schedule(p)), pollMs) : null

  function snapshot() {
    return { mode: isDir ? 'project' : 'session', root: basename(target), files: [...offsets].map(([p, offset]) => ({ file: nameOf(p), offset })) }
  }

  /** Handle /events, /__tracey/files and /__tracey/file. Returns false for other paths. */
  async function handle(req, res, url) {
    if (url.pathname === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write('retry: 2000\n\n')
      send(res, 'hello', snapshot())
      clients.add(res)
      req.on('close', () => clients.delete(res))
      return true
    }
    if (url.pathname === '/__tracey/files') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(snapshot()))
      return true
    }
    if (url.pathname === '/__tracey/file') {
      // Only files the hub tracks can be read: names are looked up, never joined into a path.
      const path = pathOf(url.searchParams.get('name') ?? '')
      if (!path) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('Not a tracked session file')
        return true
      }
      const to = offsets.get(path)
      const from = Math.min(Math.max(Number(url.searchParams.get('from')) || 0, 0), to)
      let buf
      try {
        buf = await readRange(path, from, to)
      } catch {
        res.writeHead(410, { 'content-type': 'text/plain' }).end('File is gone')
        return true
      }
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        'x-tracey-from': String(from),
        'x-tracey-to': String(from + buf.length),
        'access-control-expose-headers': 'x-tracey-from, x-tracey-to',
      })
      res.end(buf)
      return true
    }
    return false
  }

  function close() {
    if (closed) return
    closed = true
    watcher.close()
    clearInterval(heartbeat)
    if (safety) clearInterval(safety)
    for (const t of timers.values()) clearTimeout(t)
    for (const res of clients) res.end()
    clients.clear()
  }

  return { handle, close, offsets, poll, snapshot, mode: isDir ? 'project' : 'session' }
}
