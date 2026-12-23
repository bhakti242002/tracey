// OpenCode adapter: SKELETON. Detects an OpenCode database and explains that it isn't supported yet.
//
// Plan for the real adapter (verify against the current OpenCode source before building):
//
// - Storage: OpenCode keeps sessions in a SQLite database, `opencode.db`, under its data directory
//   (for example ~/.local/share/opencode/). The database runs in WAL mode, so recent writes live in
//   `opencode.db-wal` until a checkpoint. Reading only the main file can miss the newest messages:
//   the user should pick both files, or Tracey should ask OpenCode to export a session instead.
// - Reading in the browser: load the bytes into a WASM SQLite build (sql.js or wa-sqlite), attach
//   the WAL, open read-only, and never write back.
// - Mapping onto AdapterOutput (see ./types.ts), assuming the session / message / part tables:
//     session row                          -> cwd (project directory), model, firstTs / lastTs
//     message (role 'user')                -> RawStep kind 'prompt'
//     message (role 'assistant')           -> one API call: CallUsage + Tokens from its token
//                                             counts (input, output, cache read, cache write),
//                                             keyed by message id like Claude Code's message.id
//     part type 'text' / 'reasoning'       -> kind 'reply' / 'thinking'
//     part type 'tool' (call + state)      -> kind 'tool_use' (name, input, toolUseId = call id)
//                                             plus kind 'tool_result' (output, isError when the
//                                             state is an error)
// - Then analyze(out, 'opencode', 0) gives deltas, offenders and flags exactly as for Claude Code;
//   the UI needs no changes.
import type { TraceAdapter } from './types'

const SQLITE_MAGIC = 'SQLite format 3\u0000'

export const openCode: TraceAdapter = {
  id: 'opencode',
  name: 'OpenCode',
  detect: (text) => text.startsWith(SQLITE_MAGIC),
  parse: () => ({
    ok: false,
    reason:
      'This looks like an OpenCode database (opencode.db). OpenCode support isn’t built yet. For now Tracey reads Claude Code session logs (.jsonl) from ~/.claude/projects.',
  }),
}
