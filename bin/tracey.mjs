#!/usr/bin/env node
// tracey: summarise a Claude Code session from the terminal, and optionally open it in the web app.
//
//   tracey                 newest session under ~/.claude/projects
//   tracey path/to.jsonl   a specific session
//   tracey --open          also serve the built app on 127.0.0.1, open the browser and follow
//                          the session live as it grows (also works for a project folder)
//   tracey --json          machine-readable summary
//
// Everything stays on this machine: the server binds to 127.0.0.1 and serves only dist/ and the
// session file (or folder of .jsonl files) you chose.

import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { createLiveHub } from './lib/live.mjs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HELP = `Usage: tracey [session.jsonl] [options]
       tracey <project-folder | a.jsonl b.jsonl ...> [options]
       tracey --project [options]

Summarise a Claude Code session: steps, peak context, top context offenders and oops flags.
With no file, uses the newest .jsonl under ~/.claude/projects.

Given a folder or several files, summarises across sessions instead: files read again and again,
commands that keep failing and recurring edit → fail loops, ranked by the tokens they cost.

Options:
  --project     Summarise the folder of the newest session (its whole project)
  --open        Serve the Tracey web app on 127.0.0.1, open the session (or folder) in your
                browser and update it live as the agent keeps writing
  --port <n>    Port for --open (default 4178)
  --no-browser  With --open, print the URL instead of opening a browser
  --json        Print the summary as JSON
  -h, --help    Show this help
`

// ---- Arguments ---------------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { files: [], project: false, open: false, json: false, browser: true, port: 4178 }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '-h' || a === '--help') opts.help = true
    else if (a === '--open') opts.open = true
    else if (a === '--project') opts.project = true
    else if (a === '--json') opts.json = true
    else if (a === '--no-browser') opts.browser = false
    else if (a === '--port') opts.port = Number(argv[++i])
    else if (a.startsWith('--port=')) opts.port = Number(a.slice(7))
    else if (a.startsWith('-')) fail(`Unknown option ${a}. Run tracey --help.`)
    else opts.files.push(a)
  }
  if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) fail('--port needs a number from 1 to 65535.')
  return opts
}

function fail(message, code = 1) {
  process.stderr.write(`tracey: ${message}\n`)
  process.exit(code)
}

// ---- Finding the session ----------------------------------------------------------------------

/** ~/.claude/projects. os.homedir() reads %USERPROFILE% on Windows and $HOME elsewhere. */
function projectsDir() {
  const home = process.env.USERPROFILE || process.env.HOME || homedir()
  return join(home, '.claude', 'projects')
}

function newestJsonl(dir) {
  let best = null
  const walk = (d, depth) => {
    let entries
    try {
      entries = readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = join(d, e.name)
      if (e.isDirectory() && depth < 4) walk(p, depth + 1)
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        const mtime = statSync(p).mtimeMs
        if (!best || mtime > best.mtime) best = { path: p, mtime }
      }
    }
  }
  walk(dir, 0)
  return best?.path ?? null
}

// ---- Output -----------------------------------------------------------------------------------

const tty = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s))
const bold = paint('1')
const dim = paint('2')
const orange = paint('38;5;202')
const green = paint('32')

function printSummary(core, session, file) {
  const { fmt, compact, pct, duration, usd, estimateCost, defaultPreset, PRESETS, roast, FLAG_LABEL } = core
  const s = session.summary
  const preset = defaultPreset(s.model)
  const cost = estimateCost(session, preset)
  const verdict = roast(s)
  const row = (k, v) => `  ${dim(k.padEnd(16))}${v}`
  const out = []

  out.push('', `${bold(orange('Tracey'))}  ${basename(file)}`, dim(`  ${file}`), '')
  if (s.model) out.push(row('Logged model', s.model))
  out.push(row('Steps', `${fmt(s.steps)} (${fmt(s.toolCalls)} tool calls, ${fmt(s.apiCalls)} API calls)`))
  out.push(row('Duration', duration(s.durationMs)))
  out.push(row('Peak context', `${bold(fmt(s.peakTokens))} tokens${s.peakStep ? dim(` at step ${s.peakStep}`) : ''}`))
  out.push(row('Cache hit', pct(s.cacheHitRatio)))
  out.push(row('Est. cost', `${bold(usd(cost.total))} ${dim(`at ${PRESETS[preset].label} rates (est. API list price)`)}`))
  if (cost.wasted > 0) out.push(row('Wasted on oops', orange(usd(cost.wasted))))
  if (session.skippedLines) out.push(row('Skipped lines', `${fmt(session.skippedLines)} ${dim('(not valid JSON)')}`))

  out.push('', bold('  Who ate my context?'))
  if (session.offenders.length) {
    const w = Math.max(...session.offenders.map((o) => o.label.length))
    session.offenders.forEach((o, i) => {
      out.push(`  ${i + 1}. ${o.label.padEnd(w)}  ${bold(`+${compact(o.tokens)}`.padStart(7))}  ${dim(`step ${o.stepIdx}, ${pct(o.shareOfPeak)} of peak`)}`)
    })
  } else {
    out.push(dim('  No tool output added measurable context.'))
  }

  const flagged = session.steps.flatMap((st) => st.flags.map((f) => ({ step: st.idx, f })))
  out.push('', bold(`  Flags (${flagged.length})`))
  if (flagged.length) {
    for (const { step, f } of flagged) out.push(`  ${orange('!')} ${FLAG_LABEL[f.type].padEnd(14)} ${dim(`step ${String(step).padEnd(4)}`)} ${f.message}`)
  } else {
    out.push(`  ${green('✓')} No failed runs, thrash loops, wasted reads or context bloat.`)
  }

  out.push('', `  Verdict: ${bold(verdict.title)} ${dim(`(${verdict.note})`)}`, '')
  process.stdout.write(out.join('\n') + '\n')
}

function jsonSummary(core, session, file) {
  const preset = core.defaultPreset(session.summary.model)
  return {
    file,
    summary: session.summary,
    cost: { ...core.estimateCost(session, preset), preset, note: 'est. API list price' },
    offenders: session.offenders,
    flags: session.steps.flatMap((st) => st.flags.map((f) => ({ step: st.idx, ...f }))),
    verdict: core.roast(session.summary),
  }
}

// ---- Project (cross-session) mode ------------------------------------------------------------

const MAX_PROJECT_FILES = 400

/** .jsonl files in a folder, a few levels deep (Claude Code keeps them at the top of each project folder). */
function jsonlIn(dir, depth = 0, out = []) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p)
    else if (e.isDirectory() && depth < 3) jsonlIn(p, depth + 1, out)
  }
  return out
}

function projectReport(core, paths) {
  // Oldest first by last write, so session numbers follow the project's history.
  const sorted = [...new Set(paths)].map((p) => ({ p, mtime: statSync(p).mtimeMs })).sort((a, b) => a.mtime - b.mtime)
  const omitted = Math.max(sorted.length - MAX_PROJECT_FILES, 0)
  const acc = core.createCrossSessionAccumulator()
  const files = []
  const skipped = []
  for (const { p } of sorted.slice(omitted)) {
    const size = statSync(p).size
    if (size > core.MAX_TRACE_BYTES) {
      skipped.push({ file: p, reason: `${(size / 1e6).toFixed(0)} MB, over the size limit` })
      continue
    }
    const r = core.parseTraceText(readFileSync(p, 'utf8'))
    if (!r.ok) {
      skipped.push({ file: p, reason: r.reason })
      continue
    }
    acc.add(r.session, basename(p))
    files.push(p)
  }
  return { report: acc.report(), files, skipped, omitted }
}

const KIND_LABEL = { read: 'Read', command: 'Failing cmd', thrash: 'Thrash loop' }
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

function repeatsText(core, i) {
  if (i.kind === 'read') return `${core.fmt(i.occurrences)} ${i.occurrences === 1 ? 'read' : 'reads'}`
  if (i.kind === 'command') return `${core.fmt(i.occurrences)} ${i.occurrences === 1 ? 'failure' : 'failures'}`
  return `${core.fmt(i.occurrences)} cycles, ${i.loops} ${i.loops === 1 ? 'loop' : 'loops'}`
}

function printProject(core, { report, files, skipped, omitted }, title) {
  const { fmt, compact, usd } = core
  const out = []
  const row = (k, v) => `  ${dim(k.padEnd(18))}${v}`
  out.push('', `${bold(orange('Tracey'))}  ${title}`, '')
  out.push(row('Sessions', `${fmt(report.sessions.length)}${skipped.length ? dim(` (${skipped.length} ${skipped.length === 1 ? 'file' : 'files'} skipped: not sessions)`) : ''}${omitted ? dim(` (${omitted} older left out)`) : ''}`))
  out.push(row('Steps', fmt(report.totals.steps)))
  out.push(row('Tokens processed', compact(report.totals.tokensProcessed)))
  out.push(row('Est. cost', `${bold(usd(report.totals.estCostUsd))} ${dim('(est. API list price)')}`))

  out.push('', bold('  Top recurring context offenders'))
  if (report.offenders.length) {
    const top = report.offenders.slice(0, 10)
    const w = Math.min(Math.max(...top.map((i) => i.label.length), 16), 46)
    out.push(dim(`  ${'#'.padStart(2)}  ${'Kind'.padEnd(11)}  ${'File or command'.padEnd(w)}  ${'Sessions'.padStart(8)}  ${'Repeats'.padStart(17)}  ${'Δ tokens'.padStart(9)}  Worst in`))
    top.forEach((i, n) => {
      const worst = i.hits[0]
      out.push(
        `  ${String(n + 1).padStart(2)}  ${KIND_LABEL[i.kind].padEnd(11)}  ${clip(i.label, w).padEnd(w)}  ${String(i.sessionCount).padStart(8)}  ${repeatsText(core, i).padStart(17)}  ${bold(('+' + compact(i.tokens)).padStart(9))}  ${dim(`S${worst.session + 1} step ${worst.stepIdx}`)}`,
      )
    })
    if (report.offenders.length > top.length) out.push(dim(`  and ${report.offenders.length - top.length} more (--json for all)`))
  } else {
    out.push(`  ${green('✓')} Nothing repeats: no file read in 2+ sessions or over 30k tokens, no recurring failures or thrash loops.`)
  }

  const mini = (heading, items, text) => {
    if (!items.length) return
    out.push('', bold(`  ${heading}`))
    for (const i of items.slice(0, 5)) out.push(`  ${i.flagged ? orange('!') : ' '} ${clip(i.label, 56).padEnd(56)}  ${dim(text(i))}`)
  }
  mini('Commands that keep failing', report.failingCommands, (i) => `${repeatsText(core, i)} in ${i.sessionCount} ${i.sessionCount === 1 ? 'session' : 'sessions'}`)
  mini('Thrash loops by file', report.thrash, (i) => `${i.occurrences} cycles, ${i.loops} ${i.loops === 1 ? 'loop' : 'loops'}, ${i.sessionCount} ${i.sessionCount === 1 ? 'session' : 'sessions'}`)

  out.push('', bold('  Sessions') + dim(' (oldest first)'))
  const shown = report.sessions.slice(-15)
  if (shown.length < report.sessions.length) out.push(dim(`  … ${report.sessions.length - shown.length} older`))
  for (const s of shown) {
    out.push(`  ${dim(('S' + (s.index + 1)).padEnd(5))}${clip(s.name, 44).padEnd(44)}  ${fmt(s.steps).padStart(6)} steps  ${usd(s.estCostUsd).padStart(8)}  ${s.flags ? orange(`${s.flags} flags`) : dim('0 flags')}`)
  }
  const worst = report.offenders[0]?.hits[0]
  if (worst) out.push('', dim(`  Replay the worst: tracey "${files[worst.session]}"`))
  out.push('')
  process.stdout.write(out.join('\n') + '\n')
}

// ---- Local server for --open ------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
}

function serve(distDir, hub, port) {
  const root = resolve(distDir)
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    try {
      if (await hub.handle(req, res, url)) return
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' })
      res.end(String(e?.message ?? e))
      return
    }
    let rel
    try {
      rel = decodeURIComponent(url.pathname)
    } catch {
      res.writeHead(400).end('Bad request')
      return
    }
    const target = resolve(root, '.' + normalize(rel === '/' ? '/index.html' : rel))
    // Refuse anything that escapes dist/ (e.g. /../../.ssh/id_rsa).
    if (target !== root && !target.startsWith(root + sep)) {
      res.writeHead(403).end('Forbidden')
      return
    }
    const file = existsSync(target) && statSync(target).isFile() ? target : join(root, 'index.html')
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  return new Promise((ok, err) => {
    server.once('error', err)
    server.listen(port, '127.0.0.1', () => ok(server))
  })
}

/** Serve the app with live tailing of target (a session file or a folder) until Ctrl+C. */
async function openLive(target, opts) {
  const dist = join(ROOT, 'dist')
  if (!existsSync(join(dist, 'index.html'))) fail('the web app isn’t built yet. Run `npm run build` first.')
  const hub = await createLiveHub({ target })
  let server
  try {
    server = await serve(dist, hub, opts.port)
  } catch (e) {
    hub.close()
    fail(e?.code === 'EADDRINUSE' ? `port ${opts.port} is in use. Try --port ${opts.port + 1}.` : String(e?.message ?? e))
  }
  const shutdown = () => {
    hub.close()
    server.closeAllConnections?.()
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 500).unref()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  const url = `http://127.0.0.1:${opts.port}/#cli`
  const out = opts.json ? process.stderr : process.stdout
  out.write(`  Serving Tracey at ${bold(url)} ${dim('(local only, Ctrl+C to stop)')}\n`)
  out.write(`  ${green('●')} Watching ${hub.mode === 'project' ? 'this folder' : basename(target)} for changes: the page updates live.\n`)
  if (opts.browser) openBrowser(url)
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true, windowsVerbatimArguments: process.platform === 'win32' }).unref()
  } catch {
    /* the URL is printed anyway */
  }
}

// ---- Main -------------------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) return process.stdout.write(HELP)

  const corePath = join(ROOT, 'dist-cli', 'core.js')
  if (!existsSync(corePath)) fail('the CLI isn’t built yet. Run `npm run build` in the Tracey folder first.')
  const core = await import(pathToFileURL(corePath).href)

  // Project mode: a folder, several files, or --project.
  const args = opts.files.map((f) => resolve(f))
  for (const p of args) if (!existsSync(p)) fail(`can’t find ${p}`)
  const isDir = (p) => statSync(p).isDirectory()
  if (opts.project || args.length > 1 || args.some(isDir)) {
    if (opts.open && args.length > 1) fail('--open follows one session or one folder. Pass the folder that holds these files instead.')
    let roots = args
    if (!roots.length) {
      const newest = newestJsonl(projectsDir())
      if (!newest) fail(`no .jsonl sessions found under ${projectsDir()}.`)
      roots = [dirname(newest)]
    }
    const paths = roots.flatMap((p) => (isDir(p) ? jsonlIn(p) : [p]))
    if (!paths.length) fail(`no .jsonl files in ${roots.join(', ')}`)
    const result = projectReport(core, paths)
    if (!result.files.length) fail(`none of those ${paths.length} files are Claude Code sessions. First problem: ${result.skipped[0]?.reason}`)
    if (opts.json) {
      process.stdout.write(JSON.stringify({ roots, ...result, note: 'Costs are est. API list price' }, null, 2) + '\n')
    } else {
      const title = roots.length === 1 && isDir(roots[0]) ? `project ${basename(roots[0])}\n  ${dim(roots[0])}` : `${result.files.length} sessions`
      printProject(core, result, title)
    }
    if (opts.open) await openLive(roots[0], opts)
    return
  }

  let file = args[0]
  if (!file) {
    const dir = projectsDir()
    file = newestJsonl(dir)
    if (!file) fail(`no .jsonl sessions found under ${dir}. Pass a file: tracey path/to/session.jsonl`)
  }
  if (!existsSync(file)) fail(`can’t find ${file}`)
  const size = statSync(file).size
  if (size > core.MAX_TRACE_BYTES) fail(`${basename(file)} is ${(size / 1e6).toFixed(0)} MB, over the ${(core.MAX_TRACE_BYTES / 1e6).toFixed(0)} MB limit.`)

  const text = readFileSync(file, 'utf8')
  const result = core.parseTraceText(text)
  if (!result.ok) fail(result.reason)

  if (opts.json) process.stdout.write(JSON.stringify(jsonSummary(core, result.session, file), null, 2) + '\n')
  else printSummary(core, result.session, file)

  if (opts.open) await openLive(file, opts)
}

main().catch((e) => fail(e?.stack ?? String(e)))
