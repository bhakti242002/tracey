# Tracey
Live: https://tracey-dun.vercel.app/

Tracey replays a Claude Code session log and tells you where it went wrong: which tool outputs ate the context window, which reads were wasted, and where the agent got stuck in an edit-and-fail loop. A small robot acts out the session and hands you an itemised receipt at the end. Runs entirely in the browser or your terminal; nothing is uploaded.

```sh
npm install
npm run dev      # http://localhost:5173
npm test         # Vitest suite for the parser and analyzer
npm run build    # typecheck, static site in dist/, CLI core in dist-cli/
```

## Command line

```sh
npm run build
node bin/tracey.mjs                    # newest session under ~/.claude/projects
node bin/tracey.mjs path/to/session.jsonl
node bin/tracey.mjs --open             # also open it in the web app on 127.0.0.1
node bin/tracey.mjs --json             # machine-readable summary
```

`npm link` puts `tracey` on your PATH. The CLI finds the newest `.jsonl` under `%USERPROFILE%\.claude\projects` on Windows or `$HOME/.claude/projects` elsewhere, and prints steps, peak context, estimated cost, the top three context offenders, every flag and the verdict. It uses the same parser and analyzer as the web app (bundled into `dist-cli/core.js` by `vite.cli.config.ts`). `--open` serves `dist/` and that one session file on 127.0.0.1 only (`--port` to change the port, `--no-browser` to just print the URL).

Session files live in `~/.claude/projects/<project>/<session>.jsonl`. Open one (any file name works), drop it on the page, press **Paste JSONL** to paste its lines, or press **Watch demo**.

Files and pasted text are checked by content, not extension: Tracey rejects binary data, text that isn't JSON lines, and JSON without Claude Code messages, and says which it was. The screen you were on stays as it was. Lines that aren't valid JSON inside an otherwise good log are skipped and counted. Bare API messages (`{"role": …, "content": …}` per line) and a single JSON array of entries also load. With a session open, **Paste JSONL** can also copy the original trace text.

## The Agent Room

A small robot walks between four stations as the session plays:

| Station | Steps | What you see |
| --- | --- | --- |
| File shelf | Read, Grep, Glob | Carries the file it opened; gets dizzy on a repeated read |
| Workbench | Edit, Write | Types, with code flying off the board; a check when the file is saved |
| Terminal | Bash, PowerShell, web tools | The command on screen; green on success, red shake and smoke on an error |
| Chat desk | Prompts, replies, thinking | Your message arrives; the agent answers in a speech bubble |

When the replay reaches the last step, or you press **Session receipt**, the robot walks to the front of the stage and prints a thermal receipt for the session (steps, peak context, cache hit, flags, top context offenders) that you can copy or download.

Opening the demo or a file adds `#demo` or `#session` to the URL, so the browser Back button returns to the home screen. `#demo` also works as a direct link.

The meter on its back is the context it's carrying (input + cache read + cache write). It fills toward the session's peak and turns amber above 40k tokens and tangerine above 100k. Each step also has a one-line plain-English summary, with the raw JSON one click away.

## Receipt, cost and verdict

All dollar figures are estimates at API list prices, labelled `(est. API list price)`; your real bill depends on your plan. The receipt prices the session at Sonnet 5.6 or Opus 5.6 list prices (per million tokens: Sonnet $2 input / $10 output, Opus $4 / $20; cache reads cost 0.1×, 5-minute cache writes 1.25× and 1-hour writes 2× the input price). It shows:

- **Est. cost**: every API call counted once, from its input, cache read, cache write (split by TTL when the transcript records it) and output tokens.
- **Saved by caching**: what the same calls would cost with every context token billed as fresh input, minus the real cost.
- **Wasted on oops**: the cost of the calls that made a wasted read, ran a command that failed or sat in a thrash loop. Context bloat isn't counted, since that output may have been needed. It's an estimate: those calls may also have done useful work.

The ink stamp is a verdict, first match wins: any thrash loop or 2+ failed runs is **PANIC DEBUGGER**, 3+ wasted reads is **GOLDFISH MEMORY**, no oops in under 20 steps is **CLEAN SURGEON**, 90%+ from cache is **CACHE WIZARD**, otherwise **PAID IN TOKENS**.

## Sharing safely

**Blur filenames** swaps every path the agent touched for placeholders (`file_a.ts`, `dir_a`) on the stage, in bubbles, summaries, raw JSON and the receipt. It also replaces home folders with `~`, your username with `user` and the project folder name with `project`. A file that's only mentioned in passing (named in a command but never opened) can still show, so glance over a screenshot before posting.

**Sound** is off by default. The speaker button turns on small synthesised effects (Web Audio, no files): a click on edits, a bonk on failed runs and thrash loops, a boing on wasted reads and context bloat, and a printer zip for the receipt.

## Keyboard

| Key | Action |
| --- | --- |
| Space | Play or pause |
| ← / → | Previous or next step |
| O | Jump to the next oops flag |

## Who ate my context?

Every API call's context size is `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`. Each call's **Δ** is its context minus the previous call's, shown on the step card. The growth between two calls is the previous call's own output plus whatever was logged in between (tool results and prompts), so Tracey credits `Δ − previous output_tokens` to those steps, split by content size when there are several (parallel tool calls). Each `tool_result` is mapped back to the `tool_use` that asked for it through `tool_use_id`, which gives labels like `Bash: npm test` or `Read: package-lock.json`.

The three biggest contributors are listed beside the step card (click one to jump to it) and printed on the receipt. Negative growth (after compaction) is never credited, and synthetic zero-usage messages Claude Code writes after interrupted turns aren't counted as API calls.

## Flags

In order of severity:

- **Thrash loop**: `Edit`/`Write` to a file, then a `Bash` run that fails, two or more cycles in a row on the same file. Reads in between don't break the loop; a passing run or an edit to another file does. Flagged once, on the second failing run, with the file name and cycle count.
- **Failed run**: any `tool_result` with `is_error: true`.
- **Wasted read**: a `Read` of the same file and line range (`offset`/`limit`) with no `Edit`/`Write` to that file since the last read. Paths are compared with `\` and `/` treated alike. A read that failed doesn't count as having read the file.
- **Context bloat**: one tool result that added more than 5,000 tokens, or more than 25% of peak context (and at least 1,000).

## Schema and adapters

`src/parsers/types.ts` defines the agent-neutral schema (`TraceSession`, `TraceStep`, `OopsFlag`, `ContextOffender`). An adapter turns one agent's log format into steps and per-call usage; `analyze.ts` derives deltas, attribution, offenders and flags the same way for every agent.

- `claudeCode.ts`: Claude Code JSONL. Claude Code writes one entry per content block, each repeating the call's usage, so calls are deduplicated by `message.id`. Metadata entries (mode, progress, file-history-snapshot, api-request-*, ...) and `isMeta` entries are dropped.
- `openCode.ts`: a stub that recognises OpenCode's SQLite database and explains it isn't supported yet. Its header comment sketches the `opencode.db` (WAL mode) mapping.

## Tests

`npm test` runs `src/parsers/parseTrace.test.ts` (Vitest): malformed and metadata lines, parallel tool calls sharing a `message.id`, wasted-read rules, thrash-loop detection, cache math and exact Δ attribution, synthetic messages, the demo trace and adapter routing. CI (`.github/workflows/ci.yml`) runs `npm test` and `npm run build` on every push and pull request.

`legacy/index.html` is the original single-file version (from when this was called agent-diff, before receipts and Tracey).
