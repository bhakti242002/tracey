import { describe, expect, it } from 'vitest'
import { applyChunk, applyLines, isLiveSnapshot, planResync, type LiveFiles } from './liveSync'

const L1 = '{"type":"user","n":1}'
const L2 = '{"type":"assistant","n":2}'
const bytes = (s: string) => new TextEncoder().encode(s).length

describe('applyLines', () => {
  it('appends contiguous events and ignores replays', () => {
    const files: LiveFiles = new Map()
    expect(applyLines(files, { file: 'a', from: 0, to: bytes(L1 + '\n'), lines: [L1] })).toBe('applied')
    const end = bytes(L1 + '\n' + L2 + '\n')
    expect(applyLines(files, { file: 'a', from: bytes(L1 + '\n'), to: end, lines: [L2] })).toBe('applied')
    // The same event again (say, after a reconnect) changes nothing.
    expect(applyLines(files, { file: 'a', from: bytes(L1 + '\n'), to: end, lines: [L2] })).toBe('duplicate')
    expect(files.get('a')).toEqual({ text: `${L1}\n${L2}\n`, offset: end })
  })

  it('reports a gap instead of appending out of order', () => {
    const files: LiveFiles = new Map([['a', { text: `${L1}\n`, offset: 22 }]])
    expect(applyLines(files, { file: 'a', from: 40, to: 60, lines: [L2] })).toBe('gap')
    expect(files.get('a')!.offset).toBe(22)
  })
})

describe('applyChunk', () => {
  it('adds a new (even empty) file and continues it', () => {
    const files: LiveFiles = new Map()
    expect(applyChunk(files, 'a', 0, 0, '')).toBe('applied')
    expect(files.get('a')).toEqual({ text: '', offset: 0 })
    expect(applyChunk(files, 'a', 0, 22, `${L1}\n`)).toBe('applied')
    expect(applyChunk(files, 'a', 0, 22, `${L1}\n`)).toBe('duplicate')
    expect(applyChunk(files, 'a', 30, 50, 'x')).toBe('gap')
  })
})

describe('planResync', () => {
  it('fetches what is behind, refetches truncated files and drops removed ones', () => {
    const files: LiveFiles = new Map([
      ['same', { text: 'x', offset: 10 }],
      ['behind', { text: 'x', offset: 10 }],
      ['shrunk', { text: 'x', offset: 10 }],
      ['gone', { text: 'x', offset: 10 }],
    ])
    const plan = planResync(files, {
      mode: 'project',
      root: 'p',
      files: [
        { file: 'same', offset: 10 },
        { file: 'behind', offset: 25 },
        { file: 'shrunk', offset: 4 },
        { file: 'new', offset: 7 },
      ],
    })
    expect(plan.drop).toEqual(['gone'])
    expect(plan.fetch).toEqual([
      { file: 'behind', from: 10 },
      { file: 'shrunk', from: 0 },
      { file: 'new', from: 0 },
    ])
  })
})

describe('isLiveSnapshot', () => {
  it('rejects what a static server returns instead', () => {
    expect(isLiveSnapshot({ mode: 'session', root: 's.jsonl', files: [] })).toBe(true)
    expect(isLiveSnapshot('<!doctype html>')).toBe(false)
    expect(isLiveSnapshot(null)).toBe(false)
  })
})
