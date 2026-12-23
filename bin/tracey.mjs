#!/usr/bin/env node
// tracey: summarise a Claude Code session from the terminal, and optionally open it in the web app.
//
//   tracey                 newest session under ~/.claude/projects
//   tracey path/to.jsonl   a specific session
//   tracey --open          also serve the built app on 127.0.0.1 and open the browser
//   tracey --json          machine-readable summary
//
// Everything stays on this machine: the server binds to 127.0.0.1 and serves only dist/ and the
// one session file you chose.

import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HELP = `Usage: tracey [session.jsonl] [options]

Summarise a Claude Code session: steps, peak context, top context offenders and oops flags.
With no file, uses the newest .jsonl under ~/.claude/projects.

Options:
  --open        Serve the Tracey web app on 127.0.0.1 and open this session in your browser
  --port <n>    Port for --open (default 4178)
  --no-browser  With --open, print the URL instead of opening a browser
  --json        Print the summary as JSON
  -h, --help    Show this help
`

// ---- Arguments ---------------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { file: null, open: false, json: false, browser: true, port: 4178 }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '-h' || a === '--help') opts.help = true
    else if (a === '--open') opts.open = true
    else if (a === '--json') opts.json = true
    else if (a === '--no-browser') opts.browser = false
    else if (a === '--port') opts.port = Number(argv[++i])
    else if (a.startsWith('--port=')) opts.port = Number(a.slice(7))
    else if (a.startsWith('-')) fail(`Unknown option ${a}. Run tracey --help.`)
    else opts.file = a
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
  if (s.model) out.push(row('Model', s.model))
  out.push(row('Steps', `${fmt(s.steps)} (${fmt(s.toolCalls)} tool calls, ${fmt(s.apiCalls)} API calls)`))
  out.push(row('Duration', duration(s.durationMs)))
  out.push(row('Peak context', `${bold(fmt(s.peakTokens))} tokens${s.peakStep ? dim(` at step ${s.peakStep}`) : ''}`))
  out.push(row('Cache hit', pct(s.cacheHitRatio)))
  out.push(row('Est. cost', `${bold(usd(cost.total))} ${dim(`at ${PRESETS[preset].label} (est. API list price)`)}`))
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

function serve(distDir, sessionText, sessionName, port) {
  const root = resolve(distDir)
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/__tracey/session') {
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        'x-tracey-filename': encodeURIComponent(sessionName),
      })
      return res.end(sessionText)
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

  let file = opts.file && resolve(opts.file)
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

  if (!opts.open) return
  const dist = join(ROOT, 'dist')
  if (!existsSync(join(dist, 'index.html'))) fail('the web app isn’t built yet. Run `npm run build` first.')
  try {
    await serve(dist, text, basename(file), opts.port)
  } catch (e) {
    fail(e?.code === 'EADDRINUSE' ? `port ${opts.port} is in use. Try --port ${opts.port + 1}.` : String(e?.message ?? e))
  }
  const url = `http://127.0.0.1:${opts.port}/#cli`
  process.stdout.write(`  Serving Tracey at ${bold(url)} ${dim('(local only, Ctrl+C to stop)')}\n`)
  if (opts.browser) openBrowser(url)
}

main().catch((e) => fail(e?.stack ?? String(e)))
