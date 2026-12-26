// The parts of Tracey the CLI needs, bundled by vite.cli.config.ts into dist-cli/core.js so
// bin/tracey.mjs runs on plain Node with the exact parser and analyzer the web app uses.
export { parseTraceText, MAX_TRACE_BYTES } from '../parsers'
export type { TraceSession, ParseResult } from '../parsers'
export { estimateCost, defaultPreset, PRESETS, usd } from '../lib/cost'
export { roast } from '../lib/roast'
export { fmt, compact, pct, duration } from '../lib/format'
export { FLAG_LABEL } from '../lib/flags'
export { createCrossSessionAccumulator, analyzeMultipleSessions } from '../analysis/crossSession'
export type { CrossSessionReport } from '../analysis/crossSession'
