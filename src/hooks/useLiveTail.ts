// Follow a session (or a project folder) that `tracey --open` is watching: fetch what's there,
// then apply the lines the server streams over Server-Sent Events as the agent writes them.
// Opened any other way (vite dev, a static host), the first request isn't answered with JSON and
// the hook reports 'offline' without opening an EventSource.
import { useEffect, useState } from 'react'
import { applyChunk, applyLines, isLiveSnapshot, planResync, type LinesEvent, type LiveFiles, type LiveSnapshot, type LiveStatus } from '../lib/liveSync'

export interface LiveData {
  mode: LiveSnapshot['mode']
  root: string
  /** File name (relative to the watched folder) to its complete JSONL text so far. */
  files: Map<string, string>
  version: number
}

/** Coalesce bursts of lines into one re-parse. */
const FLUSH_MS = 250

export function useLiveTail(enabled: boolean) {
  const [status, setStatus] = useState<LiveStatus>('offline')
  const [data, setData] = useState<LiveData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setData(null)
    setError(null)
    if (!enabled) {
      setStatus('offline')
      return
    }
    setStatus('connecting')
    let dead = false
    let es: EventSource | null = null
    let version = 0
    const ctrl = new AbortController()
    const files: LiveFiles = new Map()
    let meta: Pick<LiveSnapshot, 'mode' | 'root'> | null = null
    // While a file is being fetched, its streamed lines wait here and are applied afterwards.
    const buffered = new Map<string, LinesEvent[]>()
    // Bumped when a file is reset or removed, so a fetch that started before that is discarded.
    const generation = new Map<string, number>()
    let flushTimer: ReturnType<typeof setTimeout> | undefined

    const flush = (now = false) => {
      clearTimeout(flushTimer)
      const run = () => {
        if (dead || !meta) return
        setData({ ...meta, files: new Map([...files].map(([k, v]) => [k, v.text])), version: ++version })
      }
      if (now) run()
      else flushTimer = setTimeout(run, FLUSH_MS)
    }

    const onLines = (ev: LinesEvent) => {
      const queue = buffered.get(ev.file)
      if (queue) return void queue.push(ev)
      const r = applyLines(files, ev)
      if (r === 'gap') void sync(ev.file, files.get(ev.file)?.offset ?? 0)
      else if (r === 'applied') flush()
    }

    const forget = (file: string) => {
      generation.set(file, (generation.get(file) ?? 0) + 1)
      files.delete(file)
    }

    /** Fetch a file from byte `from` (0 replaces what we have) and apply it. */
    async function sync(file: string, from: number) {
      if (buffered.has(file)) return // already fetching; buffered lines will reveal any remaining gap
      buffered.set(file, [])
      const gen = generation.get(file) ?? 0
      try {
        const res = await fetch(`/__tracey/file?name=${encodeURIComponent(file)}&from=${from}`, { cache: 'no-store', signal: ctrl.signal })
        if (dead || gen !== (generation.get(file) ?? 0)) return
        if (res.status === 404 || res.status === 410) {
          forget(file)
          return
        }
        if (!res.ok) return
        const f = Number(res.headers.get('x-tracey-from'))
        const t = Number(res.headers.get('x-tracey-to'))
        const text = await res.text()
        if (dead || gen !== (generation.get(file) ?? 0) || !Number.isFinite(f) || !Number.isFinite(t)) return
        if (f === 0) files.delete(file)
        applyChunk(files, file, f, t, text)
      } catch {
        /* aborted or the server went away: the next hello resyncs */
      } finally {
        const queue = buffered.get(file) ?? []
        buffered.delete(file)
        if (!dead) {
          for (const ev of queue) onLines(ev)
          flush()
        }
      }
    }

    async function resync(snap: LiveSnapshot) {
      meta = { mode: snap.mode, root: snap.root }
      const plan = planResync(files, snap)
      for (const f of plan.drop) forget(f)
      await Promise.all(plan.fetch.map(({ file, from }) => sync(file, from)))
      flush(true)
    }

    const parse = (e: MessageEvent) => {
      try {
        return JSON.parse(e.data)
      } catch {
        return null
      }
    }

    async function start() {
      let snap: unknown
      try {
        const res = await fetch('/__tracey/files', { cache: 'no-store', signal: ctrl.signal })
        snap = res.ok && (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : null
      } catch {
        snap = null
      }
      if (dead) return
      if (!isLiveSnapshot(snap)) {
        setStatus('offline')
        setError('This page wasn’t opened by `tracey --open`, or that server has stopped. Run `tracey <session.jsonl> --open` again.')
        return
      }
      if (typeof EventSource === 'undefined') {
        await resync(snap) // no live updates in this browser, but show what's there
        setStatus('offline')
        return
      }
      es = new EventSource('/events')
      es.onopen = () => setStatus('live')
      es.onerror = () => setStatus(es?.readyState === EventSource.CLOSED ? 'offline' : 'reconnecting')
      // Sent on every (re)connect: catch up on whatever happened while disconnected.
      es.addEventListener('hello', (e) => {
        const s = parse(e as MessageEvent)
        if (isLiveSnapshot(s)) void resync(s)
      })
      es.addEventListener('session-lines', (e) => {
        const ev = parse(e as MessageEvent) as LinesEvent | null
        if (ev && typeof ev.file === 'string' && Array.isArray(ev.lines)) onLines(ev)
      })
      es.addEventListener('session-added', (e) => {
        const ev = parse(e as MessageEvent)
        if (ev?.file && !files.has(ev.file)) {
          files.set(ev.file, { text: '', offset: 0 })
          flush()
        }
      })
      es.addEventListener('session-reset', (e) => {
        const ev = parse(e as MessageEvent)
        if (!ev?.file) return
        forget(ev.file)
        buffered.get(ev.file)?.splice(0) // lines queued before the reset belong to the old content
        files.set(ev.file, { text: '', offset: 0 })
        flush()
      })
      es.addEventListener('session-removed', (e) => {
        const ev = parse(e as MessageEvent)
        if (!ev?.file) return
        forget(ev.file)
        flush()
      })
    }

    void start()
    return () => {
      dead = true
      clearTimeout(flushTimer)
      ctrl.abort()
      es?.close()
    }
  }, [enabled])

  return { status, data, error }
}
