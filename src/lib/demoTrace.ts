// A synthetic, fully anonymized Claude Code session in the real transcript schema.
// It includes the metadata noise a real file has (mode, attachment, file-history-snapshot, progress)
// so the demo exercises the same parser path as an uploaded file.

type Json = Record<string, any>

const SESSION = '00000000-demo-4000-8000-000000000000'
const START = Date.parse('2026-03-14T09:30:00Z')
const MODEL = 'claude-sonnet-5-6'

let clock = 0
let uid = 0
let ctx = 0 // context tokens the model has seen so far

const ts = (advanceSec = 4) => new Date(START + (clock += advanceSec) * 1000).toISOString()
const id = (p: string) => `${p}_demo${String(++uid).padStart(3, '0')}`
const base = (type: string) => ({ type, sessionId: SESSION, uuid: id('evt'), timestamp: ts(), cwd: '/home/dev/invoice-service', version: '2.4.0' })

/** One API call: everything added since the last call is a cache write, the rest is a cache read. */
function usage(added: number) {
  const cacheRead = ctx
  ctx += added
  return { input_tokens: 3, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: added, output_tokens: 180 }
}

function assistant(blocks: Json[], added: number): Json[] {
  const msgId = id('msg')
  const u = usage(added)
  // Claude Code writes one entry per content block, each repeating the call's usage.
  return blocks.map((b) => ({ ...base('assistant'), message: { id: msgId, role: 'assistant', model: MODEL, content: [b], usage: u } }))
}

const user = (content: string | Json[]) => ({ ...base('user'), message: { role: 'user', content } })
const toolUse = (name: string, input: Json) => ({ type: 'tool_use', id: id('toolu'), name, input })
const result = (toolUseId: string, content: string, isError = false) =>
  user([{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }])

function call(name: string, input: Json, output: string, opts: { added: number; error?: boolean; thinking?: string; say?: string }) {
  const blocks: Json[] = []
  if (opts.thinking) blocks.push({ type: 'thinking', thinking: opts.thinking, signature: 'demo' })
  if (opts.say) blocks.push({ type: 'text', text: opts.say })
  const use = toolUse(name, input)
  blocks.push(use)
  return [...assistant(blocks, opts.added), result(use.id, output, opts.error)]
}

function build(): Json[] {
  clock = 0
  uid = 0
  ctx = 16_800 // system prompt + tool definitions, already cached
  const noise = (type: string, extra: Json = {}) => ({ ...base(type), ...extra })

  return [
    noise('mode', { mode: 'default' }),
    noise('permission-mode', { permissionMode: 'default' }),
    noise('file-history-snapshot', { snapshot: { trackedFileBackups: {} } }),
    user('The invoice total test passes locally but fails in CI. Find out why and fix it.'),
    noise('attachment', { attachment: { type: 'todo', content: [] } }),

    ...call('Bash', { command: 'npm test -- src/invoice', description: 'Run invoice tests' },
      'FAIL src/invoice/total.test.ts\n  ● invoice total › sums line items with tax\n\n    expect(received).toBe(expected)\n\n    Expected: "108.00"\n    Received: "107.99"\n\nTests: 1 failed, 11 passed, 12 total',
      { added: 420, error: true, say: 'I\'ll reproduce the failure first.' }),
    noise('progress', { data: { type: 'bash_progress' } }),

    ...call('Read', { file_path: 'src/invoice/total.ts' },
      'export function invoiceTotal(items: LineItem[], taxRate: number) {\n  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0)\n  return (subtotal * (1 + taxRate)).toFixed(2)\n}',
      { added: 980 }),

    ...call('Read', { file_path: 'src/invoice/total.test.ts' },
      'it(\'sums line items with tax\', () => {\n  expect(invoiceTotal(fixtures.basket, 0.08)).toBe(\'108.00\')\n})',
      { added: 640 }),

    ...call('Read', { file_path: 'test/fixtures/invoices.json' },
      '[{ "id": "inv_1", "items": [ ... 4,812 more lines ... ] }]',
      { added: 1_150 }),

    ...call('Grep', { pattern: 'toFixed|Math.round', path: 'src' },
      'src/invoice/total.ts:3\nsrc/invoice/lineItem.ts:12\nsrc/format/currency.ts:7',
      { added: 26_000 }), // the fixture read above lands in context here: a spike

    ...call('Read', { file_path: 'src/invoice/total.ts' },
      'export function invoiceTotal(items: LineItem[], taxRate: number) {\n  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0)\n  return (subtotal * (1 + taxRate)).toFixed(2)\n}',
      { added: 310, thinking: 'The CI runner uses a different Node version. Floating-point rounding of 107.995 differs from what the fixture expects, so tax should be applied in integer cents.' }),

    ...call('Edit', { file_path: 'src/invoice/total.ts', old_string: 'return (subtotal * (1 + taxRate)).toFixed(2)', new_string: 'return formatCents(roundCents(subtotal * 100 * (1 + taxRate)))' },
      'The file src/invoice/total.ts has been updated.',
      { added: 520 }),

    ...call('Bash', { command: 'npm test -- src/invoice', description: 'Re-run invoice tests' },
      'FAIL src/invoice/total.test.ts\n  ● Test suite failed to run\n\n    ReferenceError: roundCents is not defined\n\n      at invoiceTotal (src/invoice/total.ts:3:10)',
      { added: 360, error: true }),

    ...call('Edit', { file_path: 'src/invoice/total.ts', old_string: 'export function invoiceTotal', new_string: 'import { roundCents, formatCents } from \'../format/currency\'\n\nexport function invoiceTotal' },
      'The file src/invoice/total.ts has been updated.',
      { added: 410 }),

    noise('file-history-snapshot', { snapshot: { trackedFileBackups: { 'src/invoice/total.ts': {} } } }),

    ...call('Bash', { command: 'npm test -- src/invoice', description: 'Re-run invoice tests' },
      'PASS src/invoice/total.test.ts\nPASS src/invoice/lineItem.test.ts\n\nTests: 12 passed, 12 total',
      { added: 300 }),

    ...assistant([{ type: 'text', text: 'Fixed. `invoiceTotal` rounded a float with `toFixed`, so 107.995 came out as 107.99 on some runtimes. It now applies tax in integer cents using the existing `roundCents` helper. All 12 invoice tests pass.' }], 260),
    noise('last-prompt', { lastPrompt: '' }),
  ]
}

export const DEMO_FILENAME = 'demo-session.jsonl'

export function demoTraceJsonl(): string {
  return build().map((e) => JSON.stringify(e)).join('\n')
}
