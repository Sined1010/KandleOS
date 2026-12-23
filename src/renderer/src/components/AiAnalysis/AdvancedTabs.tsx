import { useEffect, useMemo, useState } from 'react'
import type { NewAnalysis, RunRequest } from '../../../../main/analysisRun'
import { modelName, providerName } from '../../../../shared/agents'
import { BOOK_VERSION, type BookView } from '../../../../shared/analysis/book'
import type { MethodId } from '../../../../shared/analysis/coverage'
import { HORIZON_LABEL, RATING_LABEL } from '../../../../shared/analysis/rating'
import { plainSentence, runsInView, takenOver } from '../../../../shared/analysis/simple'
import { locale, msg, t } from '../../../../shared/i18n'
import { useAiChanges } from '../../lib/aiChanges'
import { fixed } from '../../lib/format'
import { renderMarkdown } from '../../lib/markdown'
import { IS_MOBILE } from '../../lib/platform'
import Book from './Book'
import { METHOD, OUTCOME } from './labels'
import MoreAnalyses from './MoreAnalyses'

type Tab = 'report' | 'sources' | 'book' | 'more'
const TABS: [Tab, string][] = [
  ['report', msg('Bericht')],
  ['sources', msg('Daten & Quellen')],
  ['book', msg('Buch')],
  ['more', msg('Weitere Analysen')]
]
// misquoted is absent in files before stage 2-4c and in the counter-review.
const marks = (c: { untagged: number; mismatched: number; misquoted?: number }) =>
  [t('Zahlen ohne Kennung: {u} · abweichend: {m}', { u: fixed(c.untagged, 0), m: fixed(c.mismatched, 0) }), ...(c.misquoted ? [t('Zitate nicht in der Quelle: {q}', { q: fixed(c.misquoted, 0) })] : [])].join(' · ')

/** A reason or risk of the rating; what the simple part leaves out (figures, action words, a missing line) is said here. */
function Line({ label, text, missing }: { label: string; text: string | null | undefined; missing: boolean }) {
  if (!text?.trim() && !missing) return null
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-muted">{label}</p>
      {text?.trim() ? (
        <>
          <p className="leading-snug text-slate-300">{text}</p>
          {!plainSentence(text) && <p className="text-[11px] text-muted">{t('Satz nur im Bericht (Zahlen oder Handlungswörter)')}</p>}
        </>
      ) : (
        <p className="text-[11px] text-muted">{t('Das Modell hat diese Zeile nicht geliefert.')}</p>
      )}
    </div>
  )
}

/** „Erweitert“: report, its fact sheet, the decision book and the other methods. */
export default function AdvancedTabs({ symbol, shown, toReport, running, none, pick, notReady, test, onTest, onRun, line, replayTime, modelLoads, onLive }: { symbol: string; shown: NewAnalysis | null; toReport: number; running: boolean; /** The saved runs have come, and there is none to name. */ none: boolean; /** The phone: there are runs to pick above. */ pick: boolean; /** Why no run can start now; empty when one can. */ notReady: string; test: boolean; onTest(on: boolean): void; onRun(req: Omit<RunRequest, 'provider' | 'model'>, past?: NewAnalysis[]): Promise<NewAnalysis | null>; line(method: MethodId, past: NewAnalysis[]): string; replayTime?: number; modelLoads: number; onLive(b: BookView): void }) {
  const [tab, setTab] = useState<Tab>('report')
  // A watchlist run is not listed under the chart's symbol: it overrides `shown` until that changes.
  const [folderShown, setFolderShown] = useState<NewAnalysis | null>(null)
  useEffect(() => setFolderShown(null), [symbol, shown?.id])
  const changes = useAiChanges()
  // Its phone may have been removed together with its runs; every other run shown here comes from a list loaded again.
  useEffect(() => {
    if (IS_MOBILE || folderShown?.from !== 'phone' || !folderShown.folderId) return
    const { id, folderId } = folderShown
    void window.api.analysis.listFolder(folderId, [id]).then((l) => l.some((x) => x.id === id) || setFolderShown((x) => (x?.id === id ? null : x)), () => {})
  }, [changes]) // eslint-disable-line react-hooks/exhaustive-deps -- only a change at the PC takes a run away
  // A pick in the simple part asks for its report, also when the same run is picked again.
  useEffect(() => {
    if (!toReport) return
    setTab('report')
    setFolderShown(null)
  }, [toReport])

  // A live watchlist run, or one after the replay time, must not stay shown in replay.
  const a = (folderShown && runsInView([folderShown], replayTime).listed[0]) ?? shown
  const html = useMemo(() => (a ? renderMarkdown(a.report) : ''), [a])
  // A rating with a final report keeps its draft and counter-review apart (stage 2-5).
  const kept = useMemo(() => (a?.draftReport !== undefined && a.counterReport !== undefined ? { draft: renderMarkdown(a.draftReport), counter: renderMarkdown(a.counterReport) } : null), [a])
  const r = a?.rating
  // Only runs with the simple part (current rating version) had the lines asked for.
  const lines = !!r && a?.ratingVersion === BOOK_VERSION

  return (
    <div className="space-y-2 px-3 pb-4">
      <div className="flex flex-wrap gap-1 border-b border-line pb-2" role="tablist">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`rounded-md px-2 py-1 ${IS_MOBILE ? 'min-h-11 ' : ''}${tab === id ? 'bg-accent/14 text-accent-soft' : 'text-muted hover:bg-line hover:text-white'}`}>
            {t(label)}
          </button>
        ))}
      </div>

      {(tab === 'report' || tab === 'sources') && !a && none && <p className="text-muted">{t('Noch keine Analyse für {symbol}.', { symbol })}</p>}
      {(tab === 'report' || tab === 'sources') && !a && pick && <p className="text-muted">{t('Oben unter „Frühere Analysen“ eine Analyse wählen.')}</p>}

      {tab === 'report' && a && (
        <div className="space-y-1.5">
          <p className="text-[11px] text-muted">
            {t(METHOD[a.method])} · {new Date(a.createdAt).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' })} · {a.symbols.join(', ')}
            {!IS_MOBILE && takenOver(a)}
          </p>
          {r && (
            <div>
              <p className="font-semibold text-white">
                {r.horizon ? t('Bewertung: {rating} · Horizont {horizon}', { rating: RATING_LABEL[r.final](), horizon: HORIZON_LABEL[r.horizon]() }) : t('Bewertung: {rating}', { rating: RATING_LABEL[r.final]() })}
                {/* In v1 the rating was relative to the market. */}
                {a.ratingVersion !== BOOK_VERSION && <span className="font-normal text-muted"> · {t('v1 (gegen den Markt)')}</span>}
              </p>
              {r.draft && r.counter !== undefined && (
                <p className="text-[11px] text-muted">
                  {t('Entwurf: {draft} · Gegenprüfung: {counter} · Endbericht: {final}', { draft: RATING_LABEL[r.draft](), counter: r.counter ? RATING_LABEL[r.counter]() : '–', final: RATING_LABEL[r.final]() })}
                </p>
              )}
              {r.draft && r.counter === undefined && (
                <p className="text-[11px] text-muted">
                  {/* A failed counter (or one without a line) gave no rating of its own. */}
                  {a.counter?.failed ? t('erster Bericht: {draft} · Gegenprüfung ohne Bewertung', { draft: RATING_LABEL[r.draft]() }) : t('erster Bericht: {draft} · nach Gegenprüfung: {final}', { draft: RATING_LABEL[r.draft](), final: RATING_LABEL[r.final]() })}
                </p>
              )}
            </div>
          )}
          <Line label={t('Wichtigster Grund')} text={r?.reason} missing={lines} />
          <Line label={t('Größtes Risiko')} text={r?.risk} missing={lines} />
          <p className={`text-[11px] ${a.check.untagged || a.check.mismatched || a.check.misquoted ? 'text-amber-300' : 'text-muted'}`}>{marks(a.check)}</p>
          {a.draftCheck && <p className="text-[11px] text-muted">{`${t('Entwurf')}: ${marks(a.draftCheck)}`}</p>}
          {a.counter && (
            <p className={`text-[11px] ${a.counter.failed || a.counter.untagged || a.counter.mismatched ? 'text-amber-300' : 'text-muted'}`}>
              {/* A counter without a rating line failed, but its text is in the report with its marks. */}
              {[a.counter.failed && t('Gegenprüfung fehlgeschlagen: {reason}', { reason: a.counter.failed }), (!a.counter.failed || a.counter.untagged || a.counter.mismatched) && `${t('Gegenprüfung')}: ${marks(a.counter)}`].filter(Boolean).join(' · ')}
            </p>
          )}
          {a.followUp && <p className="text-[11px] text-muted">{t('Nachgeholt: {n} von {m} Aufrufen', { n: fixed(a.followUp.added, 0), m: fixed(a.followUp.calls.length, 0) })}</p>}
          {a.sheet.gaps.length > 0 && (
            <ul className="text-[11px] leading-snug text-amber-300">
              {a.sheet.gaps.map((g, i) => (
                <li key={i}>
                  {t('Fehlt')}: {g.what} – {g.reason}
                </li>
              ))}
            </ul>
          )}
          <div className="md select-text" dangerouslySetInnerHTML={{ __html: html }} />
          {kept &&
            ([
              [t('Entwurf'), kept.draft],
              [t('Gegenprüfung'), kept.counter]
            ] as const).map(([label, part]) => (
              <details key={label} className="text-[11px]">
                <summary className={`cursor-pointer select-none text-muted hover:text-white${IS_MOBILE ? ' min-h-11 py-3.5' : ''}`}>{label}</summary>
                <div className="md mt-1 select-text border-l border-line pl-2" dangerouslySetInnerHTML={{ __html: part }} />
              </details>
            ))}
          <p className="text-[11px] text-muted">{t('KI-Einschätzung · {model} über {provider}', { model: modelName(a.model), provider: providerName(a.provider, a.model) })}</p>
        </div>
      )}

      {tab === 'sources' && a && (
        <div className="space-y-1 text-[11px] leading-snug">
          {a.sheet.facts.map((f) => (
            <p key={f.id} className="select-text">
              <span className="text-muted">[{f.id}]</span> <span className="text-slate-300">{f.label}:</span> <span className="text-white">{f.text}</span>
              <span className="text-muted">
                {' '}
                – {f.source}, {t('Stand {date}', { date: f.date })}
              </span>
            </p>
          ))}
          {/* Foreign text as plain text only (React escapes it), so R-numbers and quote marks can be looked up. */}
          {a.sheet.reading?.map((r, i) => (
            <div key={i} className="select-text border-t border-line pt-1.5">
              <p className="text-muted">
                {r.title} – {r.source}, {t('Stand {date}', { date: r.date })}
              </p>
              <div className="whitespace-pre-wrap text-slate-300">{r.text}</div>
            </div>
          ))}
          {a.followUp && (
            <div className="border-t border-line pt-1.5 text-muted">
              <p>{t('Nachgeholt: {n} von {m} Aufrufen', { n: fixed(a.followUp.added, 0), m: fixed(a.followUp.calls.length, 0) })}</p>
              {a.followUp.calls.map((c, i) => (
                <p key={i} className="pl-2">
                  {c.name} {c.args} – {t(OUTCOME[c.outcome])}
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'book' && (replayTime === undefined ? <Book running={running} onLive={onLive} /> : <p className="text-muted">{t('Im Replay ausgeblendet – das Buch enthält Ergebnisse nach dem Stichtag.')}</p>)}

      {/* Stays mounted, so the choices made here survive a look at another tab. */}
      <div hidden={tab !== 'more'}>
        <MoreAnalyses
          symbol={symbol}
          running={running}
          notReady={notReady}
          test={test}
          onTest={onTest}
          line={line}
          replayTime={replayTime}
          modelLoads={modelLoads}
          // A failed or cancelled run leaves the tab as it is; a watchlist result comes through `shown`.
          onRun={(req, past) => void onRun(req, past).then((x) => x && setTab('report'))}
          onShow={(x) => {
            setFolderShown(x)
            setTab('report')
          }}
        />
      </div>
    </div>
  )
}
