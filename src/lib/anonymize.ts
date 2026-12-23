// "Blur filenames": swap real paths for placeholders (file_a.ts, dir_a) everywhere a step's text
// can show them, so a screenshot doesn't leak a project's layout or the user's home folder.
import type { OopsFlag, TraceSession, TraceStep } from '../parsers'

const PATH_KEYS = ['file_path', 'notebook_path', 'path']
// Home folders: C:\Users\<name>, /Users/<name>, /home/<name> (any run of slashes, so escaped JSON matches too)
const HOME_SRC = String.raw`(?:[A-Za-z]:[\\/]+Users[\\/]+|/Users/|/home/)([^\\/\s"'\`]+)`
const HOME = new RegExp(HOME_SRC, 'g')
// A replacement only matches whole names, not the middle of a longer word or path segment.
const bounded = (alts: string) => new RegExp(`(?<![\\w.-])(?:${alts})(?![\\w-])`, 'g')

const letters = (n: number): string => (n < 26 ? String.fromCharCode(97 + n) : letters(Math.floor(n / 26) - 1) + letters(n % 26))
const basename = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function deepMap(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === 'string') return f(v)
  if (Array.isArray(v)) return v.map((x) => deepMap(x, f))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepMap(x, f)]))
  return v
}

export function anonymizeTrace(trace: TraceSession): TraceSession {
  // Collect every path the agent touched, in order of first appearance.
  const placeholders = new Map<string, string>()
  let files = 0
  let dirs = 0
  for (const s of trace.steps) {
    for (const key of PATH_KEYS) {
      const p = s.input?.[key]
      if (typeof p !== 'string' || !p.trim() || placeholders.has(p)) continue
      const name = basename(p)
      const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : ''
      placeholders.set(p, ext ? `file_${letters(files++)}${ext}` : `dir_${letters(dirs++)}`)
    }
  }
  // Also catch the same files mentioned by bare name (in prose, commands and output).
  const replacements = new Map(placeholders)
  for (const [p, ph] of placeholders) {
    const name = basename(p)
    if (ph.startsWith('file_') && name.length >= 3 && !replacements.has(name)) replacements.set(name, ph)
    if (p.includes('\\')) replacements.set(p.replace(/\\/g, '/'), ph)
  }

  // The project folder (from the session's working directory) becomes "project".
  const project = trace.cwd ? basename(trace.cwd) : null

  // Usernames from home-folder paths also show up on their own (ls output, Claude Code project folder names).
  const users = new Set<string>()
  for (const s of trace.steps) for (const m of (s.detail + s.raw).matchAll(HOME)) if (m[1].length >= 3) users.add(m[1])

  const keys = [...replacements.keys()].sort((a, b) => b.length - a.length)
  const re = keys.length ? bounded(keys.map(escapeRe).join('|')) : null
  // Usernames and the project name get a looser boundary: Claude Code folder names glue them on with dashes (C--Users-name-project).
  const loose = new Map<string, string>([...users].map((u) => [u, 'user']))
  if (project && project.length >= 3) loose.set(project, 'project')
  const looseKeys = [...loose.keys()].sort((a, b) => b.length - a.length)
  const userRe = looseKeys.length ? new RegExp(`(?<![A-Za-z0-9])(?:${looseKeys.map(escapeRe).join('|')})(?![A-Za-z0-9])`, 'g') : null
  const scrub = (s: string) => {
    let out = re ? s.replace(re, (m) => replacements.get(m) ?? m) : s
    out = out.replace(HOME, '~')
    return userRe ? out.replace(userRe, (m) => loose.get(m) ?? m) : out
  }

  const scrubFlag = (f: OopsFlag): OopsFlag => ({ ...f, message: scrub(f.message), file: f.file && scrub(f.file) })

  const steps: TraceStep[] = trace.steps.map((s) => {
    let raw = s.raw
    try {
      raw = JSON.stringify(deepMap(JSON.parse(s.raw), scrub), null, 2)
    } catch {
      raw = scrub(s.raw)
    }
    return {
      ...s,
      label: scrub(s.label),
      detail: scrub(s.detail),
      raw,
      input: s.input ? (deepMap(s.input, scrub) as Record<string, any>) : s.input,
      flags: s.flags.map(scrubFlag),
      oops: s.oops ? scrubFlag(s.oops) : null,
    }
  })
  const offenders = trace.offenders.map((o) => ({ ...o, label: scrub(o.label) }))
  return { ...trace, steps, offenders }
}
