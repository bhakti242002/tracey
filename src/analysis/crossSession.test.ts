import { describe, expect, it } from 'vitest'
import { makeScrubber, redactionHints } from '../lib/anonymize'
import { session, type Op } from '../test/fixtures'
import {
  analyzeMultipleSessions,
  createCrossSessionAccumulator,
  normalizeCommand,
  normalizePath,
  READ_TOKENS_THRESHOLD,
  type CrossSessionReport,
} from './crossSession'

const read = (file_path: string, adds = 0): Op => ({ tool: 'Read', input: { file_path }, adds })
const edit = (file_path: string): Op => ({ tool: 'Edit', input: { file_path, old_string: 'a', new_string: 'b' } })
const bash = (command: string, error = false, adds = 0): Op => ({ tool: 'Bash', input: { command }, error, out: error ? 'FAIL' : 'ok', adds })

const item = (r: CrossSessionReport, kind: string, key: string) => {
  const found = [...r.reads, ...r.failingCommands, ...r.thrash].find((i) => i.kind === kind && i.key === key)
  if (!found) throw new Error(`no ${kind} item ${key}; have ${[...r.reads, ...r.failingCommands, ...r.thrash].map((i) => `${i.kind}:${i.key}`).join(', ')}`)
  return found
}

describe('normalisation', () => {
  it('makes paths relative to the session cwd, with forward slashes', () => {
    expect(normalizePath('/home/dev/app/src/a.ts', '/home/dev/app')).toEqual(['src/a.ts', 'src/a.ts'])
    expect(normalizePath('C:\\Users\\dev\\app\\src\\App.tsx', 'C:\\Users\\dev\\app')).toEqual(['src/app.tsx', 'src/App.tsx'])
    expect(normalizePath('c:/users/dev/app/src/App.tsx', 'C:\\Users\\dev\\app')[0]).toBe('src/app.tsx')
  })

  it('shows paths outside the project with the home folder as ~', () => {
    expect(normalizePath('/home/dev/.npmrc', '/home/dev/app')).toEqual(['~/.npmrc', '~/.npmrc'])
    expect(normalizePath('/etc/hosts', '/home/dev/app')[1]).toBe('/etc/hosts')
  })

  it('groups commands that differ only in cd prefixes, paths and output plumbing', () => {
    const cwd = '/home/dev/app'
    const forms = ['npm test', 'cd /home/dev/app && npm test', 'npm   test 2>&1 | tail -20', 'cd "/home/dev/app" && npm test 2>&1 | head -n 50']
    expect(new Set(forms.map((c) => normalizeCommand(c, cwd)))).toEqual(new Set(['npm test']))
    expect(normalizeCommand('node /home/dev/app/bin/x.js --flag', cwd)).toBe('node ./bin/x.js --flag')
    expect(normalizeCommand('npm run build', cwd)).not.toBe(normalizeCommand('npm test', cwd))
  })
})

describe('repeated file reads', () => {
  const a = session('/home/dev/app', [read('/home/dev/app/src/config.ts', 4000), read('/home/dev/app/src/config.ts', 4000), read('/home/dev/app/README.md', 500)])
  const b = session('/home/dev/app', [read('/home/dev/app/src/config.ts', 4500)])
  const r = analyzeMultipleSessions([a, b], ['a.jsonl', 'b.jsonl'])

  it('groups reads of the same file across sessions', () => {
    const cfg = item(r, 'read', 'src/config.ts')
    expect(cfg).toMatchObject({ occurrences: 3, sessionCount: 2, tokens: 12_500, flagged: true })
  })

  it('records one hit per session, with the step to jump to', () => {
    const cfg = item(r, 'read', 'src/config.ts')
    expect(cfg.hits.map((h) => [h.session, h.occurrences, h.tokens])).toEqual([
      [0, 2, 8000],
      [1, 1, 4500],
    ])
    const firstRead = a.steps.find((s) => s.kind === 'tool_result' && s.input?.file_path === '/home/dev/app/src/config.ts')!
    expect(cfg.hits[0].stepIdx).toBe(firstRead.idx)
  })

  it('does not flag a file read in one session below the token threshold', () => {
    expect(item(r, 'read', 'README.md').flagged).toBe(false)
  })

  it(`flags a file read in one session that cost more than ${READ_TOKENS_THRESHOLD.toLocaleString('en-US')} tokens`, () => {
    const big = analyzeMultipleSessions([session('/p', [read('/p/package-lock.json', 31_000)])])
    expect(item(big, 'read', 'package-lock.json')).toMatchObject({ sessionCount: 1, flagged: true })
  })

  it('matches the same file across clones in different folders and slash styles', () => {
    const win = session('C:\\Users\\dev\\app', [read('C:\\Users\\dev\\app\\src\\config.ts', 100)])
    const mac = session('/Users/dev/code/app', [read('/Users/dev/code/app/src/config.ts', 100)])
    const cfg = item(analyzeMultipleSessions([win, mac]), 'read', 'src/config.ts')
    expect(cfg.sessionCount).toBe(2)
  })
})

describe('recurring command failures', () => {
  const a = session('/repo', [bash('npm test', true, 900), bash('npm test', false), bash('cd /repo && npm test 2>&1 | tail -30', true, 700)])
  const b = session('/repo', [bash('npm test', true, 800), bash('npm run lint', true, 100)])
  const r = analyzeMultipleSessions([a, b])

  it('groups failing runs of the same command across sessions', () => {
    expect(item(r, 'command', 'npm test')).toMatchObject({ occurrences: 3, sessionCount: 2, tokens: 2400, flagged: true })
  })

  it('ignores runs that passed', () => {
    expect(r.failingCommands.reduce((n, i) => n + i.occurrences, 0)).toBe(4)
  })

  it('does not flag a command that failed once in one session', () => {
    expect(item(r, 'command', 'npm run lint').flagged).toBe(false)
  })

  it('flags a command that failed 3+ times in a single session', () => {
    const one = analyzeMultipleSessions([session('/r', [bash('make', true), bash('make', true), bash('make', true)])])
    expect(item(one, 'command', 'make')).toMatchObject({ sessionCount: 1, occurrences: 3, flagged: true })
  })

  it('orders failing commands by how often they failed', () => {
    expect(r.failingCommands.map((i) => i.key)).toEqual(['npm test', 'npm run lint'])
  })
})

describe('recurring thrash loops', () => {
  const loop = (file: string, cycles: number, adds = 0): Op[] => Array.from({ length: cycles }, () => [edit(file), bash('npm test', true, adds)]).flat()
  const a = session('/repo', [...loop('/repo/src/total.ts', 2, 300), bash('npm test'), ...loop('/repo/src/total.ts', 3, 200)])
  const b = session('/repo', loop('/repo/src/total.ts', 2, 100))
  const c = session('/repo', loop('/repo/src/other.ts', 2))
  const r = analyzeMultipleSessions([a, b, c])

  it('sums loops and cycles per file across the project', () => {
    const t = item(r, 'thrash', 'src/total.ts')
    expect(t).toMatchObject({ loops: 3, occurrences: 7, sessionCount: 2, flagged: true })
  })

  it("counts the tokens of every failing run in each loop", () => {
    // Session a: 2×300 + 3×200, session b: 2×100.
    expect(item(r, 'thrash', 'src/total.ts').tokens).toBe(1400)
  })

  it('jumps to where the loop started', () => {
    const t = item(r, 'thrash', 'src/total.ts')
    const firstFail = a.steps.find((s) => s.kind === 'tool_result' && s.isError)!
    expect(t.hits.find((h) => h.session === 0)?.stepIdx).toBe(firstFail.idx)
  })

  it('does not flag a single loop in one session', () => {
    expect(item(r, 'thrash', 'src/other.ts')).toMatchObject({ loops: 1, flagged: false })
  })
})

describe('report', () => {
  const a = session('/repo', [read('/repo/src/big.ts', 20_000), bash('npm test', true, 50)])
  const b = session('/repo', [read('/repo/src/big.ts', 15_000), bash('npm test', true, 50), read('/repo/src/once.ts', 100)])
  const r = analyzeMultipleSessions([a, b], ['first.jsonl', 'second.jsonl'])

  it('ranks flagged offenders of every kind by cumulative tokens', () => {
    expect(r.offenders.map((i) => `${i.kind}:${i.key}:${i.tokens}`)).toEqual(['read:src/big.ts:35000', 'command:npm test:100'])
  })

  it('summarises each session and the totals', () => {
    expect(r.sessions.map((s) => [s.index, s.name, s.steps])).toEqual([
      [0, 'first.jsonl', a.summary.steps],
      [1, 'second.jsonl', b.summary.steps],
    ])
    expect(r.totals.steps).toBe(a.summary.steps + b.summary.steps)
    expect(r.totals.estCostUsd).toBeCloseTo(r.sessions[0].estCostUsd + r.sessions[1].estCostUsd, 10)
    expect(r.sessions[0].startTs).toBeTypeOf('number')
  })

  it('gives the same result added one session at a time', () => {
    const acc = createCrossSessionAccumulator()
    acc.add(a, 'first.jsonl')
    acc.add(b, 'second.jsonl')
    expect(acc.report()).toEqual(r)
  })

  it('handles an empty project', () => {
    const empty = analyzeMultipleSessions([])
    expect(empty.offenders).toEqual([])
    expect(empty.totals.steps).toBe(0)
  })
})

describe('project-wide redaction', () => {
  const a = session('/home/alice/acme-billing', [read('/home/alice/acme-billing/src/secret-plan.ts', 10)])
  const b = session('/home/alice/acme-billing', [read('/home/alice/acme-billing/src/pricing.ts', 10), read('/home/alice/acme-billing/src/secret-plan.ts', 10)])
  const scrub = makeScrubber([redactionHints(a), redactionHints(b)])

  it('gives a file the same placeholder in every session', () => {
    expect(scrub('/home/alice/acme-billing/src/secret-plan.ts')).toBe('file_a.ts')
    expect(scrub('secret-plan.ts failed')).toBe('file_a.ts failed')
    expect(scrub('/home/alice/acme-billing/src/pricing.ts')).toBe('file_b.ts')
  })

  it('hides usernames and the project folder name', () => {
    const out = scrub('cd /home/alice/acme-billing && npm test')
    expect(out).not.toMatch(/alice|acme-billing/)
  })
})
