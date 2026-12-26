import { FileText, FolderOpen } from 'lucide-react'
import type { ReactNode } from 'react'
import type { RecurringItem } from '../analysis/crossSession'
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
  const files = r.recurringFiles

  return (
    <main className="space-y-6">
      <section className="flex flex-wrap items-baseline gap-x-6 gap-y-1.5">
        <h1 className="flex min-w-0 max-w-full items-center gap-2 text-xl font-bold tracking-tight">
          <FolderOpen size={20} aria-hidden className="shrink-0" />
          <span className="truncate" title={folder}>{folder}</span>
        </h1>
        <dl className="flex flex-wrap gap-x-6 gap-y-1.5 text-[13px]">
          <Stat label={r.sessions.length === 1 ? 'session' : 'sessions'} value={fmt(r.sessions.length)} />
          <Stat label="est. cost" value={usd(r.totals.estCostUsd)} title="Estimated at each session’s model list price (est. API list price)" />
          <Stat label="tokens processed" value={compact(r.totals.tokensProcessed)} />
          <Stat label={r.totals.failedRuns === 1 ? 'failed run' : 'failed runs'} value={fmt(r.totals.failedRuns)} flagged={r.totals.failedRuns > 0} />
          <Stat label={r.totals.wastedReads === 1 ? 'wasted read' : 'wasted reads'} value={fmt(r.totals.wastedReads)} flagged={r.totals.wastedReads > 0} />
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
            Files read in 2+ sessions or costing over {compact(READ_TOKENS_THRESHOLD)} tokens in total, ranked by the context their reads added. Click a session to replay
            it at that read.
          </p>
        </header>
        {r.sessions.length < 2 ? (
          <Empty title="Only one session loaded">
            Repeats need at least two sessions. Open two or more sessions from the same project, or the whole project folder, to see which files keep coming back.
            {files.length > 0 && ` Meanwhile, ${files.length === 1 ? '1 file' : `${files.length} files`} in this session cost over ${compact(READ_TOKENS_THRESHOLD)} tokens; see below.`}
          </Empty>
        ) : null}
        {files.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[48rem] table-fixed text-left text-[13px]">
              <colgroup>
                <col className="w-10" />
                <col />
                <col className="w-20" />
                <col className="w-16" />
                <col className="w-28" />
                <col className="w-24" />
                <col className="w-48" />
              </colgroup>
              <thead className="border-b-2 border-dashed border-line text-xs text-muted">
                <tr>
                  <th scope="col" className="py-2 pl-5 pr-2 font-medium">#</th>
                  <th scope="col" className="py-2 pr-3 font-medium">File</th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">Sessions</th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">Reads</th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">Cumulative Δ</th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium" title="Tokens spent re-reading the file with no edit since the last read">Wasted</th>
                  <th scope="col" className="py-2 pr-5 font-medium">Read in</th>
                </tr>
              </thead>
              <tbody>
                {files.map((item, n) => {
                  const text = labelOf(item)
                  // Badges in session order (S1, S2, ...), so it's clear which sessions touched the file.
                  const hits = [...item.hits].sort((x, y) => x.session - y.session)
                  return (
                    <tr key={item.key} className="border-b border-line align-top last:border-0">
                      <td className="py-2.5 pl-5 pr-2 font-mono text-xs text-muted">{n + 1}</td>
                      <td className="py-2.5 pr-3">
                        <span className="flex min-w-0 items-center gap-2">
                          <FileText size={14} aria-hidden className="shrink-0 text-muted" />
                          <span className="truncate font-mono text-[12.5px] font-medium" title={text}>{text}</span>
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{fmt(item.sessionCount)}</td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{fmt(item.occurrences)}</td>
                      <td className="py-2.5 pr-3 text-right font-mono font-semibold tabular-nums">+{fmt(item.tokens)}</td>
                      <td className={`py-2.5 pr-3 text-right font-mono tabular-nums ${item.wastedTokens ? 'font-semibold text-tangerine' : 'text-muted'}`}>
                        {item.wastedTokens ? `+${fmt(item.wastedTokens)}` : '0'}
                      </td>
                      <td className="py-2 pr-5">
                        <span className="flex flex-wrap gap-1">
                          {hits.slice(0, MAX_CHIPS).map((h) => (
                            <button
                              key={h.session}
                              type="button"
                              onClick={() => onOpen(h.session, h.stepIdx)}
                              title={`Replay ${sessionName(h.session)} at step ${h.stepIdx} (${h.occurrences} ${h.occurrences === 1 ? 'read' : 'reads'}, +${fmt(h.tokens)} tokens)`}
                              className={`rounded-md border-2 border-ink px-1.5 py-px font-mono text-[11px] font-semibold hover:bg-tangerine/25 ${
                                h.session === currentSession ? 'bg-tangerine/25' : 'bg-card'
                              }`}
                            >
                              S{h.session + 1}
                            </button>
                          ))}
                          {hits.length > MAX_CHIPS && <span className="self-center font-mono text-[11px] text-muted">+{hits.length - MAX_CHIPS}</span>}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : r.sessions.length >= 2 ? (
          <Empty title="No recurring files">
            No file was read in two or more of these sessions, and none cost over {compact(READ_TOKENS_THRESHOLD)} tokens in total. Failing commands and edit → fail loops
            are listed below.
          </Empty>
        ) : null}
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
          <table className="w-full min-w-[54rem] table-fixed text-left text-[13px]">
            <colgroup>
              <col className="w-14" />
              <col />
              <col className="w-48" />
              <col className="w-20" />
              <col className="w-28" />
              <col className="w-24" />
              <col className="w-20" />
              <col className="w-40" />
            </colgroup>
            <thead className="border-b-2 border-dashed border-line text-xs text-muted">
              <tr>
                <th scope="col" className="py-2 pl-5 pr-2 font-medium">#</th>
                <th scope="col" className="py-2 pr-3 font-medium">Session</th>
                <th scope="col" className="py-2 pr-3 font-medium">Started</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Steps</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Peak context</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Est. cost</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Flags</th>
                <th scope="col" className="py-2 pr-5 font-medium">Verdict</th>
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
                  <td
                    className={`py-2 pr-3 text-right font-mono tabular-nums ${s.flags ? 'font-semibold text-tangerine' : ''}`}
                    title={s.flagged.length ? s.flagged.map((x) => `Step ${x.stepIdx}: ${scrub ? scrub(x.message) : x.message}`).join('\n') : undefined}
                  >
                    {fmt(s.flags)}
                  </td>
                  <td className="truncate py-2 pr-5 text-xs font-semibold" title={s.archetype.note}>
                    {s.archetype.title}
                  </td>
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

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="px-5 py-5">
      <p className="text-[14px] font-semibold">{title}</p>
      <p className="mt-1 max-w-[72ch] text-[13.5px] leading-relaxed text-muted">{children}</p>
    </div>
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
