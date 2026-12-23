import { describe, expect, it } from 'vitest'
import { demoTraceJsonl } from '../lib/demoTrace'
import { estimateCost } from '../lib/cost'
import { openCode } from './openCode'
import { parseTraceText, type TraceSession } from './index'

// ---- Fixture builders ----------------------------------------------------------------------
// Claude Code writes one JSONL entry per content block. Entries from the same API call share
// message.id and each repeats the call's full usage, so asst() reproduces that exactly.

type Json = Record<string, any>
let seq = 0
const ts = () => new Date(Date.UTC(2026, 0, 1, 12, 0, seq++)).toISOString()

/** usage for one API call: cache read, cache write, fresh input, output. */
const U = (cacheRead: number, cacheWrite: number, input = 3, output = 100) => ({
  input_tokens: input,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: cacheWrite,
  output_tokens: output,
})

const user = (text: string): Json => ({ type: 'user', timestamp: ts(), message: { role: 'user', content: text } })

function asst(id: string, usage: Json, ...blocks: Json[]): Json[] {
  return blocks.map((b) => ({
    type: 'assistant',
    timestamp: ts(),
    message: { id, role: 'assistant', model: 'claude-sonnet-5-6', content: [b], usage },
  }))
}

const use = (id: string, name: string, input: Json): Json => ({ type: 'tool_use', id, name, input })

const result = (toolUseId: string, content: string, isError = false): Json => ({
  type: 'user',
  timestamp: ts(),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }] },
})

const jsonl = (...entries: (Json | Json[])[]) => entries.flat().map((e) => JSON.stringify(e)).join('\n')

function parse(text: string): TraceSession {
  const r = parseTraceText(text)
  if (!r.ok) throw new Error(`expected a valid trace, got: ${r.reason}`)
  return r.session
}

const flagsOf = (s: TraceSession, type: string) => s.steps.filter((x) => x.flags.some((f) => f.type === type))

/** A tool call made in its own API call, followed by its result. */
let callNo = 0
function toolCall(name: string, input: Json, out = 'ok', isError = false, usage = U(1000, 10)): Json[] {
  const n = ++callNo
  return [...asst(`msg_${n}`, usage, use(`tu_${n}`, name, input)), result(`tu_${n}`, out, isError)]
}

// ---- (a) Malformed lines and metadata noise ------------------------------------------------

describe('(a) malformed lines and metadata noise', () => {
  it('skips noise entries and counts malformed lines', () => {
    const text = [
      JSON.stringify({ type: 'mode', mode: 'default' }),
      JSON.stringify({ type: 'permission-mode', permissionMode: 'acceptEdits' }),
      JSON.stringify({ type: 'progress', data: { message: 'working' } }),
      JSON.stringify({ type: 'file-history-snapshot', snapshot: { files: {} } }),
      '{"type":"user", this is not json',
      '',
      'plain garbage',
      JSON.stringify(user('Fix the bug')),
      JSON.stringify(asst('msg_a', U(0, 500), { type: 'text', text: 'On it.' })[0]),
    ].join('\r\n')
    const s = parse(text)
    expect(s.steps.map((x) => x.kind)).toEqual(['prompt', 'reply'])
    expect(s.skippedLines).toBe(2)
    expect(s.summary.apiCalls).toBe(1)
  })

  it('rejects a file that is only metadata, with a reason', () => {
    const text = jsonl({ type: 'mode' }, { type: 'progress' }, { type: 'file-history-snapshot' })
    const r = parseTraceText(text)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/no Claude Code messages/)
  })

  it('rejects empty, binary and non-JSON input', () => {
    expect(parseTraceText('').ok).toBe(false)
    expect(parseTraceText('\u0000\u0001\u0002binary').ok).toBe(false)
    expect(parseTraceText('just some words\nand more').ok).toBe(false)
  })

  it('ignores isMeta entries', () => {
    const s = parse(jsonl({ ...user('<command-name>/clear</command-name>'), isMeta: true }, user('real prompt')))
    expect(s.steps).toHaveLength(1)
    expect(s.steps[0].detail).toBe('real prompt')
  })
})

// ---- (b) Parallel tool_use blocks sharing a message.id -------------------------------------

describe('(b) parallel tool calls in one API call', () => {
  const usage = U(9000, 1000, 5, 300)
  const s = parse(
    jsonl(
      user('Look at these three files'),
      asst(
        'msg_parallel',
        usage,
        use('tu_1', 'Read', { file_path: '/p/a.ts' }),
        use('tu_2', 'Read', { file_path: '/p/b.ts' }),
        use('tu_3', 'Read', { file_path: '/p/c.ts' }),
      ),
      result('tu_1', 'a'),
      result('tu_2', 'b'),
      result('tu_3', 'c'),
    ),
  )

  it('counts the call once, not once per block', () => {
    expect(s.summary.apiCalls).toBe(1)
    expect(s.calls.size).toBe(1)
    expect(s.summary.toolCalls).toBe(3)
  })

  it('does not triple the token totals', () => {
    expect(s.summary.totalCacheRead).toBe(9000)
    expect(s.summary.totalCacheWrite).toBe(1000)
    expect(s.summary.totalInput).toBe(5)
    expect(s.summary.totalOutput).toBe(300)
    expect(s.summary.peakTokens).toBe(10_005)
  })

  it('gives the baseline delta to the first block only', () => {
    const uses = s.steps.filter((x) => x.kind === 'tool_use')
    expect(uses.map((x) => x.delta)).toEqual([10_005, null, null])
  })

  it('maps each tool_result to its tool_use by id', () => {
    const results = s.steps.filter((x) => x.kind === 'tool_result')
    expect(results.map((r) => r.input?.file_path)).toEqual(['/p/a.ts', '/p/b.ts', '/p/c.ts'])
    expect(results.every((r) => r.callId === 'msg_parallel')).toBe(true)
  })
})

// ---- (c) WASTED_READ -------------------------------------------------------------------------

describe('(c) wasted reads', () => {
  it('does not flag Read(A) → Edit(A) → Read(A)', () => {
    const s = parse(
      jsonl(
        user('go'),
        toolCall('Read', { file_path: '/p/a.ts' }),
        toolCall('Edit', { file_path: '/p/a.ts', old_string: 'x', new_string: 'y' }),
        toolCall('Read', { file_path: '/p/a.ts' }),
      ),
    )
    expect(flagsOf(s, 'WASTED_READ')).toHaveLength(0)
    expect(s.summary.wastedReads).toBe(0)
  })

  it('flags Read(A) → Read(A) and points at the first read', () => {
    const s = parse(jsonl(user('go'), toolCall('Read', { file_path: '/p/a.ts' }), toolCall('Read', { file_path: '/p/a.ts' })))
    const flagged = flagsOf(s, 'WASTED_READ')
    expect(flagged).toHaveLength(1)
    const firstRead = s.steps.find((x) => x.kind === 'tool_use')!
    expect(flagged[0].oops?.firstStep).toBe(firstRead.idx)
    expect(flagged[0].oops?.file).toBe('/p/a.ts')
    expect(s.summary.wastedReads).toBe(1)
  })

  it('still flags when only an edit to a different file sits in between', () => {
    const s = parse(
      jsonl(
        user('go'),
        toolCall('Read', { file_path: '/p/a.ts' }),
        toolCall('Write', { file_path: '/p/b.ts', content: '' }),
        toolCall('Read', { file_path: '/p/a.ts' }),
      ),
    )
    expect(flagsOf(s, 'WASTED_READ')).toHaveLength(1)
  })

  it('treats Windows and POSIX separators as the same file', () => {
    const s = parse(jsonl(user('go'), toolCall('Read', { file_path: 'C:\\p\\a.ts' }), toolCall('Read', { file_path: 'C:/p/a.ts' })))
    expect(flagsOf(s, 'WASTED_READ')).toHaveLength(1)
  })

  it('does not flag different line ranges of the same file', () => {
    const s = parse(
      jsonl(
        user('go'),
        toolCall('Read', { file_path: '/p/big.ts', offset: 1, limit: 200 }),
        toolCall('Read', { file_path: '/p/big.ts', offset: 201, limit: 200 }),
      ),
    )
    expect(flagsOf(s, 'WASTED_READ')).toHaveLength(0)
  })

  it('does not count a read that failed as having read the file', () => {
    const s = parse(
      jsonl(user('go'), toolCall('Read', { file_path: '/p/new.ts' }, 'File does not exist.', true), toolCall('Read', { file_path: '/p/new.ts' })),
    )
    expect(flagsOf(s, 'WASTED_READ')).toHaveLength(0)
  })
})

// ---- (d) THRASH_LOOP -------------------------------------------------------------------------

describe('(d) thrash loops', () => {
  const edit = (file = '/p/a.ts') => toolCall('Edit', { file_path: file, old_string: '1', new_string: '2' })
  const failingTest = () => toolCall('Bash', { command: 'npm test' }, 'FAIL src/a.test.ts', true)
  const passingTest = () => toolCall('Bash', { command: 'npm test' }, 'PASS')

  it('flags Edit(A) → failing Bash, twice in a row, with the file name', () => {
    const s = parse(jsonl(user('fix it'), edit(), failingTest(), edit(), failingTest()))
    const flagged = flagsOf(s, 'THRASH_LOOP')
    expect(flagged).toHaveLength(1)
    expect(flagged[0].oops?.type).toBe('THRASH_LOOP') // outranks the FAILED_RUN on the same step
    expect(flagged[0].oops?.file).toBe('/p/a.ts')
    expect(flagged[0].oops?.cycles).toBe(2)
    expect(flagged[0].oops?.message).toMatch(/a\.ts/)
    expect(s.summary.thrashLoops).toBe(1)
    expect(s.summary.failedRuns).toBe(2)
  })

  it('counts further cycles on the same flag instead of adding new ones', () => {
    const s = parse(jsonl(user('fix it'), edit(), failingTest(), edit(), failingTest(), edit(), failingTest()))
    const flagged = flagsOf(s, 'THRASH_LOOP')
    expect(flagged).toHaveLength(1)
    expect(flagged[0].flags.find((f) => f.type === 'THRASH_LOOP')?.cycles).toBe(3)
  })

  it('does not flag a single edit → failure cycle', () => {
    const s = parse(jsonl(user('fix it'), edit(), failingTest(), edit(), passingTest()))
    expect(flagsOf(s, 'THRASH_LOOP')).toHaveLength(0)
  })

  it('resets after a passing run', () => {
    const s = parse(jsonl(user('fix it'), edit(), failingTest(), edit(), passingTest(), edit(), failingTest()))
    expect(flagsOf(s, 'THRASH_LOOP')).toHaveLength(0)
  })

  it('resets when the edits move to another file', () => {
    const s = parse(jsonl(user('fix it'), edit('/p/a.ts'), failingTest(), edit('/p/b.ts'), failingTest()))
    expect(flagsOf(s, 'THRASH_LOOP')).toHaveLength(0)
  })

  it('is not broken by reads between the cycles', () => {
    const s = parse(jsonl(user('fix it'), edit(), failingTest(), toolCall('Read', { file_path: '/p/log.txt' }), edit(), failingTest()))
    expect(flagsOf(s, 'THRASH_LOOP')).toHaveLength(1)
  })

  it('keeps FAILED_RUN on every error result', () => {
    const s = parse(jsonl(user('run'), toolCall('Bash', { command: 'make' }, 'error', true)))
    expect(flagsOf(s, 'FAILED_RUN')).toHaveLength(1)
  })
})

// ---- (e) Cache math and Δ attribution ------------------------------------------------------

describe('(e) cache math and context attribution', () => {
  // call 1: 8,000 cache read + 1,990 cache write + 10 fresh = 10,000 in context; writes 100 output.
  // A Bash result comes back. call 2: 10,000 read + 6,097 write + 3 fresh = 16,100.
  // Δ = 6,100. Of that, 100 is call 1's own output, so 6,000 is credited to the Bash result.
  const s = parse(
    jsonl(
      user('run the tests'),
      asst('msg_1', U(8000, 1990, 10, 100), use('tu_test', 'Bash', { command: 'npm test' })),
      result('tu_test', 'x'.repeat(24_000)),
      asst('msg_2', U(10_000, 6097, 3, 50), { type: 'text', text: 'Tests pass.' }),
    ),
  )

  it('sums fresh input, cache read and cache write into context size', () => {
    const [c1, c2] = s.steps.filter((x) => x.tokens).map((x) => x.tokens!)
    expect(c1).toEqual({ input: 10, cacheRead: 8000, cacheWrite: 1990, total: 10_000 })
    expect(c2.total).toBe(16_100)
    expect(s.summary.peakTokens).toBe(16_100)
  })

  it('computes the cache hit ratio over all input tokens', () => {
    expect(s.summary.totalCacheRead).toBe(18_000)
    expect(s.summary.totalCacheWrite).toBe(8087)
    expect(s.summary.totalInput).toBe(13)
    expect(s.summary.cacheHitRatio).toBeCloseTo(18_000 / 26_100, 10)
  })

  it('records the per-call Δ on the first step of each call', () => {
    const withDelta = s.steps.filter((x) => x.delta !== null)
    expect(withDelta.map((x) => x.delta)).toEqual([10_000, 6100])
  })

  it('credits the Δ, minus the previous output, to the tool result', () => {
    const r = s.steps.find((x) => x.kind === 'tool_result')!
    expect(r.attributed).toBe(6000)
    expect(s.offenders[0]).toMatchObject({ stepIdx: r.idx, label: 'Bash: npm test', tool: 'Bash', tokens: 6000 })
    expect(s.offenders[0].toolUseStep).toBe(s.steps.find((x) => x.toolUseId === 'tu_test' && x.kind === 'tool_use')!.idx)
    expect(s.offenders[0].shareOfPeak).toBeCloseTo(6000 / 16_100, 10)
  })

  it('flags the result as CONTEXT_BLOAT (over 5,000 tokens)', () => {
    const r = s.steps.find((x) => x.kind === 'tool_result')!
    expect(r.flags.map((f) => f.type)).toEqual(['CONTEXT_BLOAT'])
    expect(r.isError).toBe(false)
    expect(s.summary.contextBloats).toBe(1)
  })

  it('splits one Δ across parallel results by size, summing exactly', () => {
    const p = parse(
      jsonl(
        user('go'),
        asst('m1', U(1000, 0, 0, 0), use('t1', 'Read', { file_path: '/p/big.ts' }), use('t2', 'Read', { file_path: '/p/small.ts' })),
        result('t1', 'x'.repeat(3000)),
        result('t2', 'x'.repeat(1000)),
        asst('m2', U(1000, 1001, 0, 0), { type: 'text', text: 'done' }),
      ),
    )
    const [big, small] = p.steps.filter((x) => x.kind === 'tool_result')
    expect(big.attributed + small.attributed).toBe(1001)
    expect(big.attributed).toBe(751)
    expect(small.attributed).toBe(250)
    expect(p.offenders.map((o) => o.label)).toEqual(['Read: big.ts', 'Read: small.ts'])
  })

  it('never credits negative growth (e.g. after compaction)', () => {
    const p = parse(
      jsonl(
        user('go'),
        asst('m1', U(50_000, 0), use('t1', 'Bash', { command: 'ls' })),
        result('t1', 'a b c'),
        asst('m2', U(2000, 0), { type: 'text', text: 'compacted' }),
      ),
    )
    expect(p.steps.find((x) => x.callId === 'm2' && x.tokens)?.delta).toBe(2003 - 50_003)
    expect(p.steps.every((x) => x.attributed >= 0)).toBe(true)
    expect(p.offenders).toHaveLength(0)
  })

  it('ignores synthetic zero-usage messages instead of faking a drop and a spike', () => {
    const p = parse(
      jsonl(
        user('go'),
        asst('m1', U(40_000, 0), { type: 'text', text: 'working' }),
        [{ type: 'assistant', timestamp: ts(), message: { id: 'syn', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }], usage: U(0, 0, 0, 0) } }],
        user('.'),
        asst('m2', U(40_000, 600), { type: 'text', text: 'ok' }),
      ),
    )
    expect(p.summary.apiCalls).toBe(2)
    // Δ is measured against the last real call (600), minus that call's 100 output tokens.
    expect(p.steps.filter((x) => x.delta !== null).map((x) => x.delta)).toEqual([40_003, 600])
    expect(p.offenders).toEqual([expect.objectContaining({ label: 'Your prompt: .', tokens: 500 })])
  })

  it('excludes context bloat from "wasted on oops" cost', () => {
    expect(estimateCost(s, 'sonnet').wasted).toBe(0)
  })
})

// ---- End to end and adapters ---------------------------------------------------------------

describe('bundled demo trace', () => {
  const s = parse(demoTraceJsonl())

  it('parses with the expected shape', () => {
    expect(s.agent).toBe('claude-code')
    expect(s.summary.apiCalls).toBeGreaterThan(5)
    expect(s.summary.failedRuns).toBeGreaterThanOrEqual(2)
    expect(s.summary.wastedReads).toBeGreaterThanOrEqual(1)
  })

  // The 26k spike shows up on the Grep call, but what caused it is the fixture Read result that
  // entered context just before that call. Attribution must name the Read, not the Grep.
  it('blames the fixture read, not the call where the spike shows up', () => {
    expect(s.offenders[0].label).toBe('Read: invoices.json')
    expect(s.offenders[0].tokens).toBeGreaterThan(20_000)
    expect(s.offenders.length).toBeLessThanOrEqual(3)
  })
})

describe('adapters', () => {
  it('routes SQLite files to the OpenCode stub, which explains itself', () => {
    const sqlite = 'SQLite format 3\u0000' + '\u0000'.repeat(100)
    expect(openCode.detect(sqlite)).toBe(true)
    const r = parseTraceText(sqlite)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/OpenCode/)
  })

  it('accepts bare { role, content } API messages', () => {
    const s = parse(jsonl({ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'hello' }] }))
    expect(s.steps).toHaveLength(2)
  })
})
