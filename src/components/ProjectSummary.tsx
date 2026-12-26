import { FileText, FolderOpen, Repeat, TerminalSquare } from 'lucide-react'
import type { RecurringItem, RecurringKind } from '../analysis/crossSession'
import { READ_TOKENS_THRESHOLD } from '../analysis/crossSession'
import { usd } from '../lib/cost'
import { compact, fmt } from '../lib/format'
import { MAX_PROJECT_FILES, type Project } from '../lib/project'

interface Props {
  project: Project
  /** Set when "Blur filenames" is on. */
  scrub: ((s: string) => string) | null
  /** The session currently in the replay tab, if any. */
  currentSession: number | null
  onOpen: (session: number, stepIdx?: number) => void
}

const KIND: Record<RecurringKind, { label: string; Icon: typeof FileText }> = {
  read: { label: 'Read', Icon: FileText },
  command: { label: 'Failing command', Icon: TerminalSquare },
  thrash: { label: 'Thrash loop', Icon: Repeat },
}

const MAX_CHIPS = 5

function repeats(i: RecurringItem): string {
  if (i.kind === 'read') return `${fmt(i.occurrences)} ${i.occurrences === 1 ? 'read' : 'reads'}`
  if (i.kind === 'command') return `${fmt(i.occurrences)} ${i.occurrences === 1 ? 'failure' : 'failures'}`
  return `${fmt(i.occurrences)} cycles, ${fmt(i.loops ?? 0)} ${i.loops === 1 ? 'loop' : 'loops'}`
}

export function ProjectSummary({ project, scrub, currentSession, onOpen }: Props) {
  const r = project.report
  const sessionName = (i: number) => (scrub ? `Session ${i + 1}` : r.sessions[i].name)
  // Reads and thrash loops redact from the raw path (exact placeholder); commands from the normalised text.
  const labelOf = (i: RecurringItem) => (scrub ? scrub(i.kind === 'command' ? i.label : i.example) : i.label)
  const folder = project.folderName ? (scrub ? 'Project folder' : project.folderName) : 'Selected sessions'

  return (
    <main className="space-y-6">
      <section className="flex flex-wrap items-baseline gap-x-6 gap-y-1.5">
        <h1 className="flex min-w-0 max-w-full items-center gap-2 text-xl font-bold tracking-tight">
          <FolderOpen size={20} aria-hidden className="shrink-0" />
          <span className="truncate" title={folder}>{folder}</span>
        </h1>
        <dl className="flex flex-wrap gap-x-6 gap-y-1.5 text-[13px]">
          <Stat label={r.sessions.length === 1 ? 'session' : 'sessions'} value={fmt(r.sessions.length)} />
          <Stat label="steps" value={fmt(r.totals.steps)} />
          <Stat label="tokens processed" value={compact(r.totals.tokensProcessed)} />
          <Stat label="est. cost" value={usd(r.totals.estCostUsd)} title="Estimated at each session’s model list price (est. API list price)" />
          <Stat label="recurring offenders" value={fmt(r.offenders.length)} flagged={r.offenders.length > 0} />
        </dl>
      </section>

      {(project.skipped.length > 0 || project.omitted > 0) && (
        <details className="rounded-lg border-2 border-dashed border-line px-4 py-2.5 text-[13px] text-muted">
          <summary className="cursor-pointer font-medium text-ink">
            {project.skipped.length > 0 && `${fmt(project.skipped.length)} ${project.skipped.length === 1 ? 'file wasn’t a session' : 'files weren’t sessions'}`}
            {project.skipped.length > 0 && project.omitted > 0 && ', '}
            {project.omitted > 0 && `${fmt(project.omitted)} older ${project.omitted === 1 ? 'file' : 'files'} left out (limit ${fmt(MAX_PROJECT_FILES)})`}
          </summary>
          <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
            {project.skipped.map((s, i) => (
              <li key={i}>
                <span className="font-mono text-ink">{scrub ? `file ${i + 1}` : s.name}</span>: {s.reason}
              </li>
            ))}
          </ul>
        </details>
      )}

      <section className="card overflow-hidden" aria-labelledby="offenders-heading">
        <header className="border-b-2 border-ink px-5 py-3.5">
          <h2 id="offenders-heading" className="text-base font-bold">Top recurring context offenders</h2>
          <p className="text-[13px] text-muted">
            Files read in 2+ sessions or costing over {compact(READ_TOKENS_THRESHOLD)} tokens, commands that keep failing, and repeated edit → fail loops. Ranked by the
            context their results added.
          </p>
        </header>
        {r.offenders.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[46rem] table-fixed text-left text-[13px]">
              <colgroup>
                <col className="w-10" />
                <col />
                <col className="w-20" />
                <col className="w-36" />
                <col className="w-28" />
                <col className="w-44" />
              </colgroup>
              <thead className="border-b-2 border-dashed border-line text-xs text-muted">
                <tr>
                  <th scope="col" className="py-2 pl-5 pr-2 font-medium">#</th>
                  <th scope="col" className="py-2 pr-3 font-medium">File or command</th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">Sessions</th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">Repeats</th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">Cumulative Δ</th>
                  <th scope="col" className="py-2 pr-5 font-medium">Jump to session</th>
                </tr>
              </thead>
              <tbody>
                {r.offenders.map((item, n) => {
                  const { label, Icon } = KIND[item.kind]
                  const text = labelOf(item)
                  return (
                    <tr key={`${item.kind}:${item.key}`} className="border-b border-line last:border-0 align-top">
                      <td className="py-2.5 pl-5 pr-2 font-mono text-xs text-muted">{n + 1}</td>
                      <td className="py-2.5 pr-3">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="flex shrink-0 items-center gap-1 rounded-full border-2 border-ink bg-paper px-2 py-px text-[11px] font-semibold" title={label}>
                            <Icon size={12} aria-hidden />
                            <span className="hidden sm:inline">{label}</span>
                          </span>
                          <span className="truncate font-mono text-[12.5px] font-medium" title={text}>{text}</span>
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{fmt(item.sessionCount)}</td>
                      <td className="whitespace-nowrap py-2.5 pr-3 text-right font-mono tabular-nums">{repeats(item)}</td>
                      <td className="py-2.5 pr-3 text-right font-mono font-semibold tabular-nums">+{fmt(item.tokens)}</td>
                      <td className="py-2 pr-5">
                        <span className="flex flex-wrap gap-1">
                          {item.hits.slice(0, MAX_CHIPS).map((h) => (
                            <button
                              key={h.session}
                              type="button"
                              onClick={() => onOpen(h.session, h.stepIdx)}
                              title={`${sessionName(h.session)}, step ${h.stepIdx}: ${h.occurrences}×, +${fmt(h.tokens)} tokens`}
                              className={`rounded-md border-2 border-ink px-1.5 py-px font-mono text-[11px] font-semibold hover:bg-tangerine/25 ${
                                h.session === currentSession ? 'bg-tangerine/25' : 'bg-card'
                              }`}
                            >
                              S{h.session + 1}
                            </button>
                          ))}
                          {item.hits.length > MAX_CHIPS && <span className="self-center font-mono text-[11px] text-muted">+{item.hits.length - MAX_CHIPS}</span>}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="px-5 py-5 text-[13.5px] text-muted">
            Nothing repeats across these sessions: no file read in two sessions or over {compact(READ_TOKENS_THRESHOLD)} tokens, no command failing again and again, and no
            recurring edit → fail loop.
          </p>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <MiniList
          title="Commands that keep failing"
          empty="No failed commands."
          items={r.failingCommands}
          labelOf={labelOf}
          detail={(i) => `${repeats(i)}, ${fmt(i.sessionCount)} ${i.sessionCount === 1 ? 'session' : 'sessions'}`}
          onOpen={onOpen}
        />
        <MiniList
          title="Thrash loops by file"
          empty="No edit → fail loops."
          items={r.thrash}
          labelOf={labelOf}
          detail={(i) => `${repeats(i)}, ${fmt(i.sessionCount)} ${i.sessionCount === 1 ? 'session' : 'sessions'}`}
          onOpen={onOpen}
        />
      </div>

      <section className="card overflow-hidden" aria-labelledby="sessions-heading">
        <h2 id="sessions-heading" className="border-b-2 border-ink px-5 py-3.5 text-base font-bold">Sessions</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] table-fixed text-left text-[13px]">
            <colgroup>
              <col className="w-14" />
              <col />
              <col className="w-48" />
              <col className="w-20" />
              <col className="w-28" />
              <col className="w-24" />
              <col className="w-20" />
            </colgroup>
            <thead className="border-b-2 border-dashed border-line text-xs text-muted">
              <tr>
                <th scope="col" className="py-2 pl-5 pr-2 font-medium">#</th>
                <th scope="col" className="py-2 pr-3 font-medium">Session</th>
                <th scope="col" className="py-2 pr-3 font-medium">Started</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Steps</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Peak context</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Est. cost</th>
                <th scope="col" className="py-2 pr-5 text-right font-medium">Flags</th>
              </tr>
            </thead>
            <tbody>
              {r.sessions.map((s) => (
                <tr key={s.index} className={`border-b border-line last:border-0 ${s.index === currentSession ? 'bg-tangerine/10' : ''}`}>
                  <td className="py-2 pl-5 pr-2 font-mono text-xs text-muted">S{s.index + 1}</td>
                  <td className="py-2 pr-3">
                    <button type="button" onClick={() => onOpen(s.index)} className="block max-w-full truncate font-mono text-[12.5px] font-medium underline decoration-line decoration-2 underline-offset-2 hover:decoration-tangerine" title={`Replay ${sessionName(s.index)}`}>
                      {sessionName(s.index)}
                    </button>
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 text-muted">{s.startTs ? new Date(s.startTs).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '–'}</td>
                  <td className="py-2 pr-3 text-right font-mono tabular-nums">{fmt(s.steps)}</td>
                  <td className="py-2 pr-3 text-right font-mono tabular-nums">{fmt(s.peakTokens)}</td>
                  <td className="py-2 pr-3 text-right font-mono tabular-nums">{usd(s.estCostUsd)}</td>
                  <td className={`py-2 pr-5 text-right font-mono tabular-nums ${s.flags ? 'font-semibold text-tangerine' : ''}`}>{fmt(s.flags)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t-2 border-dashed border-line px-5 py-2.5 text-xs text-muted">Costs are estimates at each session’s model list price (est. API list price). Sessions are numbered oldest first.</p>
      </section>
    </main>
  )
}

const MINI_ROWS = 8

function MiniList({
  title,
  empty,
  items,
  labelOf,
  detail,
  onOpen,
}: {
  title: string
  empty: string
  items: RecurringItem[]
  labelOf: (i: RecurringItem) => string
  detail: (i: RecurringItem) => string
  onOpen: (session: number, stepIdx?: number) => void
}) {
  return (
    <section className="card p-4">
      <h2 className="text-sm font-bold">{title}</h2>
      {items.length ? (
        <ol className="mt-2.5 space-y-1">
          {items.slice(0, MINI_ROWS).map((i) => {
            const top = i.hits[0]
            const text = labelOf(i)
            return (
              <li key={i.key}>
                <button
                  type="button"
                  onClick={() => onOpen(top.session, top.stepIdx)}
                  className="w-full rounded-lg border-2 border-transparent px-2.5 py-1.5 text-left hover:border-line hover:bg-paper"
                  title={`Open session S${top.session + 1} at step ${top.stepIdx}`}
                >
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] font-medium" title={text}>{text}</span>
                    {i.flagged && <span className="shrink-0 rounded-full bg-tangerine px-1.5 text-[10.5px] font-bold">recurring</span>}
                  </span>
                  <span className="block font-mono text-[11px] text-muted">{detail(i)}</span>
                </button>
              </li>
            )
          })}
          {items.length > MINI_ROWS && <li className="px-2.5 pt-1 text-xs text-muted">and {fmt(items.length - MINI_ROWS)} more</li>}
        </ol>
      ) : (
        <p className="mt-2 text-[13px] text-muted">{empty}</p>
      )}
    </section>
  )
}

function Stat({ label, value, flagged, title }: { label: string; value: string; flagged?: boolean; title?: string }) {
  return (
    <div className="flex items-baseline gap-1.5" title={title}>
      <dt className="order-2 text-muted">{label}</dt>
      <dd className={`font-mono text-[15px] font-semibold tabular-nums ${flagged ? 'rounded bg-tangerine px-1' : ''}`}>{value}</dd>
    </div>
  )
}
