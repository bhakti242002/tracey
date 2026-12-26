// Tests the live hub against real files and a real HTTP server: appended lines are streamed once,
// unfinished lines wait for their newline, and truncation starts the file over.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLiveHub, splitLines } from './live.mjs'

const line = (n) => JSON.stringify({ type: 'assistant', n }) + '\n'

let dir
let hub
let server
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tracey-live-'))
})
afterEach(async () => {
  hub?.close()
  hub = undefined
  if (server) await new Promise((r) => server.close(r))
  server = undefined
  rmSync(dir, { recursive: true, force: true })
})

/** Fake response that records what the hub writes to an SSE client. */
function recorder() {
  const chunks = []
  const req = { on() {} }
  const res = { writeHead() {}, write: (c) => chunks.push(c), end() {} }
  const events = () =>
    chunks
      .join('')
      .split('\n\n')
      .filter((b) => b.startsWith('event: '))
      .map((b) => {
        const [ev, data] = b.split('\n')
        return { event: ev.slice(7), data: JSON.parse(data.slice(6)) }
      })
  return { req, res, events, chunks }
}

async function connect(h) {
  const r = recorder()
  await h.handle(r.req, r.res, new URL('http://x/events'))
  return r
}

describe('splitLines', () => {
  it('drops blank lines and CRs, counts invalid JSON and types', () => {
    const r = splitLines(Buffer.from('{"type":"user"}\r\n\n{"type":"assistant"}\nnope\n'))
    expect(r.lines).toEqual(['{"type":"user"}', '{"type":"assistant"}', 'nope'])
    expect(r.invalid).toBe(1)
    expect(r.types).toEqual({ user: 1, assistant: 1 })
  })
})

describe('createLiveHub (file)', () => {
  it('starts after the existing complete lines and streams only new ones', async () => {
    const f = join(dir, 's.jsonl')
    writeFileSync(f, line(1) + line(2) + '{"type":"ass') // a half-written line at the end
    hub = await createLiveHub({ target: f, pollMs: 0, debounceMs: 5 })
    const start = Buffer.byteLength(line(1) + line(2))
    expect(hub.offsets.get(f)).toBe(start)

    const c = await connect(hub)
    expect(c.events()[0]).toMatchObject({ event: 'hello', data: { mode: 'session', files: [{ file: 's.jsonl', offset: start }] } })

    // Nothing complete yet: no event, offset unchanged.
    await hub.poll(f)
    expect(c.events().filter((e) => e.event === 'session-lines')).toHaveLength(0)

    // Finish the half line and add one more: both arrive, once, with the right range.
    appendFileSync(f, 'istant","n":3}\n' + line(4))
    await hub.poll(f)
    await hub.poll(f) // polling again must not repeat anything
    const lines = c.events().filter((e) => e.event === 'session-lines')
    expect(lines).toHaveLength(1)
    expect(lines[0].data.lines).toEqual(['{"type":"assistant","n":3}', line(4).trim()])
    expect(lines[0].data.from).toBe(start)
    expect(lines[0].data.to).toBe(Buffer.byteLength(line(1) + line(2) + '{"type":"assistant","n":3}\n' + line(4)))
    expect(lines[0].data.types).toEqual({ assistant: 2 })
  })

  it('resets on truncation and reads the new content from the top', async () => {
    const f = join(dir, 's.jsonl')
    writeFileSync(f, line(1) + line(2) + line(3))
    hub = await createLiveHub({ target: f, pollMs: 0 })
    const c = await connect(hub)
    writeFileSync(f, line(9))
    await hub.poll(f)
    const evs = c.events().slice(1)
    expect(evs.map((e) => e.event)).toEqual(['session-reset', 'session-lines'])
    expect(evs[1].data).toMatchObject({ from: 0, to: line(9).length, lines: [line(9).trim()] })
  })

  it('reports a deleted file once', async () => {
    const f = join(dir, 's.jsonl')
    writeFileSync(f, line(1))
    hub = await createLiveHub({ target: f, pollMs: 0 })
    const c = await connect(hub)
    rmSync(f)
    await hub.poll(f)
    await hub.poll(f)
    expect(c.events().slice(1)).toEqual([{ event: 'session-removed', data: { file: 's.jsonl' } }])
  })

  it('picks up appends through fs.watch without manual polling', async () => {
    const f = join(dir, 's.jsonl')
    writeFileSync(f, line(1))
    hub = await createLiveHub({ target: f, pollMs: 100, debounceMs: 10 })
    const c = await connect(hub)
    appendFileSync(f, line(2))
    await waitFor(() => c.events().some((e) => e.event === 'session-lines'))
    const lines = c.events().filter((e) => e.event === 'session-lines')
    expect(lines.flatMap((e) => e.data.lines)).toEqual([line(2).trim()])
  })
})

describe('createLiveHub (folder)', () => {
  it('tracks existing files and announces new ones', async () => {
    writeFileSync(join(dir, 'a.jsonl'), line(1))
    writeFileSync(join(dir, 'notes.txt'), 'ignored\n')
    hub = await createLiveHub({ target: dir, pollMs: 0 })
    expect(hub.snapshot()).toMatchObject({ mode: 'project', files: [{ file: 'a.jsonl' }] })
    const c = await connect(hub)
    const b = join(dir, 'b.jsonl')
    writeFileSync(b, line(2))
    await hub.poll(b)
    const evs = c.events().slice(1)
    expect(evs.map((e) => e.event)).toEqual(['session-added', 'session-lines'])
    expect(evs[1].data).toMatchObject({ file: 'b.jsonl', from: 0, lines: [line(2).trim()] })
  })
})

describe('HTTP endpoints', () => {
  async function listen(h) {
    server = createServer(async (req, res) => {
      if (!(await h.handle(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end()
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    return `http://127.0.0.1:${server.address().port}`
  }

  it('serves byte ranges of tracked files only', async () => {
    const f = join(dir, 's.jsonl')
    writeFileSync(f, line(1) + line(2) + '{"partial')
    hub = await createLiveHub({ target: f, pollMs: 0 })
    const base = await listen(hub)

    const all = await fetch(`${base}/__tracey/file?name=s.jsonl&from=0`)
    expect(await all.text()).toBe(line(1) + line(2)) // never the unfinished line
    expect(all.headers.get('x-tracey-to')).toBe(String(Buffer.byteLength(line(1) + line(2))))

    const tail = await fetch(`${base}/__tracey/file?name=s.jsonl&from=${line(1).length}`)
    expect(await tail.text()).toBe(line(2))
    expect(tail.headers.get('x-tracey-from')).toBe(String(line(1).length))

    expect((await fetch(`${base}/__tracey/file?name=../package.json`)).status).toBe(404)
    expect(await (await fetch(`${base}/__tracey/files`)).json()).toMatchObject({ mode: 'session', files: [{ file: 's.jsonl' }] })
  })

  it('streams SSE: hello, then only newly appended complete lines', async () => {
    const f = join(dir, 's.jsonl')
    writeFileSync(f, line(1))
    hub = await createLiveHub({ target: f, pollMs: 0, heartbeatMs: 30 })
    const base = await listen(hub)
    const ctrl = new AbortController()
    const res = await fetch(`${base}/events`, { signal: ctrl.signal })
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/)
    expect(res.headers.get('cache-control')).toBe('no-cache')

    let text = ''
    const reader = res.body.getReader()
    const pump = (async () => {
      const dec = new TextDecoder()
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ done: true }))
        if (done) return
        text += dec.decode(value)
      }
    })()

    await waitFor(() => text.includes('event: hello'))
    appendFileSync(f, line(2) + '{"type":"user"')
    await hub.poll(f)
    appendFileSync(f, '}\n')
    await hub.poll(f)
    await waitFor(() => (text.match(/event: session-lines/g) ?? []).length === 2 && text.includes(': ping'))
    ctrl.abort()
    await pump

    const datas = text
      .split('\n\n')
      .filter((b) => b.startsWith('event: session-lines'))
      .map((b) => JSON.parse(b.split('\n')[1].slice(6)))
    expect(datas.map((d) => d.lines)).toEqual([[line(2).trim()], ['{"type":"user"}']])
    expect(datas[1].from).toBe(datas[0].to) // contiguous, nothing repeated
    expect(text).not.toContain('"n":1') // existing content isn't re-sent over the stream
  })
})

async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 15))
  }
}
