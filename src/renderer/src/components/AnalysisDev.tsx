import { BrainCircuit, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { NewAnalysis, Step } from '../../../main/analysisRun'
import { modelsFor, providerById, serverUrlFor } from '../../../shared/agents'
import type { BookKind, BookView } from '../../../shared/analysis/book'
import type { CoverageRow, MethodId } from '../../../shared/analysis/coverage'
import { HORIZON_LABEL, RATING_LABEL } from '../../../shared/analysis/rating'
import type { Outcome } from '../../../shared/analysis/tools'
import { WATCH_MAX, WATCH_MIN } from '../../../shared/analysis/watchlist'
import { locale, msg, t } from '../../../shared/i18n'
import { formatChange, ipcError } from '../lib/format'
import { renderMarkdown } from '../lib/markdown'
import { PANEL_CLOSE, SIDE_PANEL } from '../lib/platform'
import { useStore } from '../store/useStore'

/** Opens the panel (from the analysis tab, whose menu closes meanwhile); ChartArea holds the open state. */
export const OPEN_ANALYSIS_DEV = 'kandleos:analysis-dev'

const METHODS: [MethodId, string][] = [
  ['technical', msg('Technik')],
  ['risk', msg('Risiko')],
  ['compare', msg('Vergleich')],
  ['watchlist', msg('Watchlist')],
  ['scenarios', msg('Szenarien')],
  ['rating', msg('Bewertung')],
  ['thesis', msg('Thesen-Prüfung')]
]
// A thesis review checks the report of one of these.
const REVIEWABLE: MethodId[] = ['technical', 'risk', 'compare', 'scenarios']
const dateOf = (sec: number) => new Date(sec * 1000).toLocaleDateString(locale())
const STEP: Record<Step, string> = {
  data: msg('Daten holen …'),
  settle: msg('Buch abrechnen …'),
  lessons: msg('Lehren schreiben …'),
  compute: msg('Rechnen …'),
  fetch: msg('Daten nachholen …'),
  write: msg('Modell schreibt …'),
  counter: msg('Gegenprüfung …'),
  check: msg('Zahlen prüfen …')
}
const PART: Record<CoverageRow['part'], string> = { candles: msg('Kurse'), benchmark: msg('Vergleichsindex'), events: msg('Insider und Meldungen'), riskFree: msg('Risikofreier Zins'), forecast: msg('Prognosemodell') }
const STATE: Record<CoverageRow['state'], [string, string]> = {
  full: [msg('vorhanden'), 'text-up'],
  partial: [msg('teilweise'), 'text-amber-300'],
  none: [msg('fehlt'), 'text-down-soft']
}

/** Count 0 shows a dash, never a 0 %. */
const avg = (v: number, n: number) => (n > 0 ? formatChange(v) : '–')

const METHOD_LABEL = new Map<string, string>(METHODS)
const PART_LABEL = new Map<string, string>([...Object.entries(PART), ['followUp', msg('Nachholen')]])
const OUTCOME: Record<Outcome, string> = {
  added: msg('hinzugefügt'),
  none: msg('nichts Neues'),
  refused: msg('abgelehnt'),
  failed: msg('fehlgeschlagen'),
  repeat: msg('wiederholt'),
  limit: msg('über der Grenze')
}
// These methods have no tool that fits them.
const NO_FOLLOW_UP: MethodId[] = ['thesis', 'scenarios', 'watchlist']
/** The book's basis key (`methods|parts|version`) in words; a name the view does not know stays as it is. */
const basisText = (key: string) => {
  const [methods = '', parts = ''] = key.split('|')
  const words = (s: string, sep: string, labels: Map<string, string>) =>
    s.split(sep).filter(Boolean).map((x) => (labels.has(x) ? t(labels.get(x)!) : x))
  return [words(methods, '+', METHOD_LABEL).join(' + '), words(parts, ',', PART_LABEL).join(', ')].filter(Boolean).join(' · ')
}

/** The book's table by basis and rating, then its entries, newest first. */
function BookList({ book }: { book: BookView }) {
  const settled = (id: string, h: 5 | 20) => book.settled.find((x) => x.id === id && x.h === h)
  const result = (id: string, h: 5 | 20) => {
    const s = settled(id, h)
    if (s) return s.excess !== null ? t('Überrendite {v}', { v: formatChange(s.excess) }) : `${formatChange(s.ret)} ${t('ohne Index')}`
    return book.dropped.some((d) => d.id === id && d.h === h) ? t('nicht abrechenbar') : t('offen')
  }
  if (book.entries.length === 0) return <p className="mt-2 text-muted">{t('Noch keine Einträge')}</p>
  return (
    <div className="mt-2 space-y-2">
      {book.rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[11px]">
            <thead className="text-muted">
              <tr>
                <th className="font-normal">{t('Grundlage')}</th>
                <th className="font-normal">{t('Bewertung')}</th>
                <th className="font-normal">{t('Ø Überrendite 5 Tage')}</th>
                <th className="font-normal">{t('Ø Überrendite 20 Tage')}</th>
                <th className="font-normal">{t('Ø Rendite 20 Tage ohne Index')}</th>
              </tr>
            </thead>
            <tbody>
              {book.rows.map((r, i) => (
                <tr key={i} className="align-top text-slate-300">
                  <td className="break-words">{basisText(r.basis)}</td>
                  <td>{RATING_LABEL[r.rating]()}</td>
                  <td>{avg(r.excess5, r.n5)}{r.n5 > 0 && ` (${r.n5})`}</td>
                  <td>{avg(r.excess20, r.n20)}{r.n20 > 0 && ` (${r.n20})`}</td>
                  <td>{avg(r.abs20, r.nAbs20)}{r.nAbs20 > 0 && ` (${r.nAbs20})`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ul className="space-y-1.5">
        {[...book.entries].sort((a, b) => b.decidedAt - a.decidedAt).slice(0, 50).map((e) => (
          <li key={e.id} className="leading-snug">
            <span className="text-slate-300">
              {new Date(e.decidedAt).toLocaleDateString(locale())} · {e.symbol} · {RATING_LABEL[e.rating]()}
            </span>
            <span className="text-muted">
              {' '}
              · {t('{h} Tage', { h: 5 })}: {result(e.id, 5)} · {t('{h} Tage', { h: 20 })}: {result(e.id, 20)}
            </span>
            {book.lessons[e.id]?.text && <p className="text-[11px] text-muted">{book.lessons[e.id].text}</p>}
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * The own AI analysis while it is built (stage 1a): development builds only, PC only. Method, coverage, start,
 * progress, report with its sources and the figure check. The full screens come with stage 1d.
 */
export default function AnalysisDev({ symbol, open, onClose }: { symbol: string; open: boolean; onClose: () => void }) {
  const config = useStore((s) => s.agentsConfig)
  const [method, setMethod] = useState<MethodId>('technical')
  const [others, setOthers] = useState('')
  const folders = useStore((s) => s.folders)
  const [folderId, setFolderId] = useState('')
  const [rows, setRows] = useState<CoverageRow[]>([])
  const [step, setStep] = useState<Step | null>(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<NewAnalysis[]>([])
  const [shownId, setShownId] = useState<string | null>(null)
  const calibrate = useStore((s) => s.forecastRun.calibrate)
  const [test, setTest] = useState(false)
  const [followUp, setFollowUp] = useState(true)
  const [sourceId, setSourceId] = useState<string | null>(null)
  const [bookKind, setBookKind] = useState<BookKind | null>(null)
  const [book, setBook] = useState<BookView | null>(null)
  const [bookError, setBookError] = useState('')

  useEffect(() => window.api.analysis.onStep(setStep), [])

  const folder = folders.find((f) => f.id === folderId) ?? folders.find((f) => f.symbols.includes(symbol)) ?? folders[0]
  const symbols = useMemo(() => {
    if (method === 'watchlist') return folder?.symbols ?? []
    const extra = others.toUpperCase().split(/[\s,;]+/).filter(Boolean)
    return method === 'compare' ? [...new Set([symbol, ...extra])].slice(0, 5) : [symbol]
  }, [method, others, symbol, folder])

  useEffect(() => {
    if (!open) return
    let live = true
    void window.api.analysis.coverage(method, symbols).then((r) => live && setRows(r)).catch(() => live && setRows([]))
    return () => {
      live = false
    }
  }, [open, method, symbols])

  const running = step !== null
  // The run just finished: a watchlist run is saved under its first value, so this symbol's list may lack it.
  const finished = useRef<NewAnalysis | null>(null)
  useEffect(() => {
    if (!open || running) return
    let live = true
    void window.api.analysis
      .list(symbol)
      .then((l) => {
        const f = finished.current
        if (live) setSaved(f && !l.some((x) => x.id === f.id) ? [f, ...l] : l)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [open, symbol, running])
  useEffect(() => {
    finished.current = null
    setShownId(null)
    setSourceId(null)
  }, [symbol])

  useEffect(() => {
    if (open && !bookKind) loadBook('live')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- opens the live book once
  }, [open])

  const reviewable = useMemo(() => saved.filter((a) => a.raw && REVIEWABLE.includes(a.method)), [saved])
  const bookReq = useRef(0)
  const loadBook = (kind: BookKind) => {
    const req = ++bookReq.current
    setBookKind(kind)
    setBookError('')
    setBook(null)
    // Only the newest request may set the result, else a slow earlier one shows the wrong book.
    window.api.analysis.book(kind).then(
      (b) => req === bookReq.current && setBook(b),
      (e) => {
        if (req !== bookReq.current) return
        setBook(null)
        setBookError(ipcError(e))
      }
    )
  }

  const shown = saved.find((a) => a.id === shownId) ?? saved[0]
  const html = useMemo(() => (shown ? renderMarkdown(shown.report) : ''), [shown])
  if (!open) return null

  const provider = providerById(config.provider)
  const model = modelsFor(config.provider, config.models[config.provider]).deep
  const needsSource = method === 'thesis' && !reviewable.some((a) => a.id === sourceId)
  const start = async () => {
    setError('')
    setStep('data')
    try {
      const a = await window.api.analysis.run({ method, symbols, provider: config.provider, model, calibrate, ...(test ? { book: 'test' as const } : {}), ...(followUp ? {} : { followUp: false }), ...(method === 'thesis' && sourceId ? { sourceId } : {}), ...serverUrlFor(config) })
      finished.current = a
      setSaved((l) => [a, ...l.filter((x) => x.id !== a.id)])
      setShownId(a.id)
      if (bookKind) loadBook(bookKind)
    } catch (e) {
      setError(ipcError(e))
    } finally {
      setStep(null)
    }
  }

  return (
    <aside className={`${SIDE_PANEL} flex flex-col text-xs`} onPointerDown={(e) => e.stopPropagation()} aria-label={t('KI-Analyse (Entwicklung)')}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <BrainCircuit size={16} className="text-accent" />
        <span className="font-semibold text-white">{t('KI-Analyse (Entwicklung)')}</span>
        <span className="truncate text-muted">{symbol}</span>
        <button onClick={onClose} className={PANEL_CLOSE} aria-label={t('Schließen')}>
          <X size={15} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-2 p-3">
          <div className="flex gap-1" role="radiogroup" aria-label={t('Methode')}>
            {METHODS.map(([id, label]) => (
              <button
                key={id}
                role="radio"
                aria-checked={method === id}
                disabled={running}
                onClick={() => setMethod(id)}
                className={`rounded-md px-2 py-1 ${method === id ? 'bg-accent/14 text-accent-soft' : 'text-muted hover:bg-line hover:text-white'}`}
              >
                {t(label)}
              </button>
            ))}
          </div>
          {method === 'compare' && (
            <input
              value={others}
              onChange={(e) => setOthers(e.target.value)}
              disabled={running}
              placeholder={t('Weitere Symbole, mit Komma getrennt')}
              aria-label={t('Weitere Symbole, mit Komma getrennt')}
              className="w-full rounded-md bg-bg px-2 py-1 text-slate-200 outline-none ring-1 ring-line"
            />
          )}
          {method === 'watchlist' && (
            <>
              <select
                value={folder?.id ?? ''}
                onChange={(e) => setFolderId(e.target.value)}
                disabled={running}
                className="w-full rounded-md bg-bg px-1.5 py-1 text-slate-200 outline-none ring-1 ring-line"
                aria-label={t('Ordner')}
              >
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} · {t('{n} Werte', { n: String(f.symbols.length) })}
                  </option>
                ))}
              </select>
              {symbols.length > WATCH_MAX && <p className="text-muted">{t('Höchstens {n} Werte – den Ordner aufteilen', { n: String(WATCH_MAX) })}</p>}
              {symbols.length < WATCH_MIN && <p className="text-muted">{t('Mindestens {n} Werte nötig', { n: String(WATCH_MIN) })}</p>}
            </>
          )}
          {method === 'thesis' && (
            <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={t('Thesen-Prüfung')}>
              {reviewable.length === 0 && <p className="text-muted">{t('Erst eine Analyse dieses Werts erstellen')}</p>}
              {reviewable.map((a) => (
                <button
                  key={a.id}
                  role="radio"
                  aria-checked={sourceId === a.id}
                  disabled={running}
                  onClick={() => setSourceId(a.id)}
                  className={`rounded-md px-2 py-1 ${sourceId === a.id ? 'bg-accent/14 text-accent-soft' : 'text-muted hover:bg-line hover:text-white'}`}
                >
                  {t(METHODS.find(([id]) => id === a.method)?.[1] ?? a.method)} · {dateOf(a.asOf)}
                </button>
              ))}
            </div>
          )}
          <div className="rounded-lg bg-bg p-2 ring-1 ring-line">
            <p className="mb-1 font-semibold text-slate-200">{t('Daten für {symbols}', { symbols: symbols.join(', ') })}</p>
            {rows.map((r, i) => (
              <p key={i} className="leading-snug">
                <span className="text-slate-300">
                  {t(PART[r.part])}
                  {r.symbol ? ` ${r.symbol}` : ''}:
                </span>{' '}
                <span className={STATE[r.state][1]}>{t(STATE[r.state][0])}</span>
                {r.reason && <span className="text-muted"> – {r.reason}</span>}
              </p>
            ))}
          </div>
          <p className="text-[11px] leading-snug text-muted">{t('Modell: {model} über {provider}', { model, provider: t(provider.label) })}</p>
          <label className="flex items-center gap-2 text-slate-300" data-hint={t('Läufe gehen in ein eigenes Test-Buch und liefern den Live-Läufen nie Lehren.')} aria-description={t('Läufe gehen in ein eigenes Test-Buch und liefern den Live-Läufen nie Lehren.')}>
            <input type="checkbox" checked={test} disabled={running} onChange={(e) => setTest(e.target.checked)} />
            {t('Test-Lauf (eigenes Buch)')}
          </label>
          <label className="flex items-center gap-2 text-slate-300">
            <input type="checkbox" checked={followUp && !NO_FOLLOW_UP.includes(method)} disabled={running || NO_FOLLOW_UP.includes(method)} onChange={(e) => setFollowUp(e.target.checked)} />
            {t('Nachholen (Modell holt Daten nach)')}
          </label>
          {running ? (
            <div className="flex items-center gap-2">
              <span className="text-slate-200">
                {t(STEP[step])}
                {/* http() has no abort signal: the model's answer is waited for (analysisRun.ts). */}
                {(step === 'write' || step === 'fetch') && <span className="block text-[11px] text-muted">{t('Abbrechen wirkt erst, wenn das Modell geantwortet hat')}</span>}
              </span>
              <button onClick={() => void window.api.analysis.cancel()} className="ml-auto rounded-md px-2 py-1 text-muted ring-1 ring-line hover:bg-line hover:text-white">
                {t('Abbrechen')}
              </button>
            </div>
          ) : (
            <button
              onClick={() => void start()}
              disabled={(method === 'compare' && symbols.length < 2) || (method === 'watchlist' && (symbols.length < WATCH_MIN || symbols.length > WATCH_MAX)) || needsSource}
              className="w-full rounded-lg bg-brand px-3 py-1.5 font-semibold text-white shadow-glow hover:brightness-110 disabled:opacity-50"
            >
              {t('Analyse starten')}
            </button>
          )}
          {error && <p className="whitespace-pre-wrap text-down">{error}</p>}
        </div>

        {shown && (
          <div className="border-t border-line">
            <div className="px-3 pt-3">
              <select
                value={shown.id}
                onChange={(e) => setShownId(e.target.value)}
                className="w-full rounded-md bg-bg px-1.5 py-1 text-slate-200 outline-none ring-1 ring-line"
                aria-label={t('Gespeicherte Analysen')}
              >
                {saved.map((a) => (
                  <option key={a.id} value={a.id}>
                    {new Date(a.createdAt).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' })} · {t(METHODS.find(([id]) => id === a.method)?.[1] ?? a.method)} · {a.symbols.join(', ')}
                  </option>
                ))}
              </select>
              {shown.rating && (
                <p className="mt-2 text-sm font-semibold text-white">
                  {shown.rating.horizon
                    ? t('KI-Einschätzung: {rating} · Horizont {horizon}', { rating: RATING_LABEL[shown.rating.final](), horizon: HORIZON_LABEL[shown.rating.horizon]() })
                    : t('KI-Einschätzung: {rating}', { rating: RATING_LABEL[shown.rating.final]() })}
                  {shown.rating.draft && shown.rating.draft !== shown.rating.final && (
                    <span className="ml-2 text-[11px] font-normal text-muted">{t('erster Bericht: {rating}', { rating: RATING_LABEL[shown.rating.draft]() })}</span>
                  )}
                </p>
              )}
              {shown.rating?.reason && <p className="mt-1 leading-snug text-slate-300">{shown.rating.reason}</p>}
              <p className="mt-2 text-[11px] text-muted">
                {t('KI-Einschätzung · {model} über {provider}', { model: shown.model, provider: t(providerById(shown.provider).label) })}
              </p>
              <p className={`text-[11px] ${shown.check.untagged || shown.check.mismatched ? 'text-amber-300' : 'text-muted'}`}>
                {t('Zahlen ohne Kennung: {u} · abweichend: {m}', { u: shown.check.untagged, m: shown.check.mismatched })}
              </p>
              {shown.counter && (
                <p className={`text-[11px] ${shown.counter.failed || shown.counter.untagged || shown.counter.mismatched ? 'text-amber-300' : 'text-muted'}`}>
                  {shown.counter.failed
                    ? t('Gegenprüfung fehlgeschlagen: {reason}', { reason: shown.counter.failed })
                    : `${t('Gegenprüfung')}: ${t('Zahlen ohne Kennung: {u} · abweichend: {m}', { u: shown.counter.untagged, m: shown.counter.mismatched })}`}
                </p>
              )}
              {shown.sheet.gaps.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-[11px] leading-snug text-muted">
                  {shown.sheet.gaps.map((g, i) => (
                    <li key={i}>
                      {g.what} – {g.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="md mx-3 mb-4 mt-2 select-text" dangerouslySetInnerHTML={{ __html: html }} />
            {shown.followUp && (
              <div className="mx-3 mb-4 text-[11px] leading-snug text-muted">
                <p>{t('Nachgeholt: {n} von {m} Aufrufen', { n: String(shown.followUp.added), m: String(shown.followUp.calls.length) })}</p>
                {shown.followUp.calls.map((c, i) => (
                  <p key={i} className="pl-2">
                    {c.name} {c.args} – {t(OUTCOME[c.outcome])}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="border-t border-line p-3">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-200">{t('Entscheidungs-Buch')}</span>
            <div className="flex gap-1" role="radiogroup" aria-label={t('Entscheidungs-Buch')}>
              {(['live', 'test'] as const).map((k) => (
                <button
                  key={k}
                  role="radio"
                  aria-checked={bookKind === k}
                  onClick={() => loadBook(k)}
                  className={`rounded-md px-2 py-1 ${bookKind === k ? 'bg-accent/14 text-accent-soft' : 'text-muted hover:bg-line hover:text-white'}`}
                >
                  {k === 'live' ? t('Live') : t('Test')}
                </button>
              ))}
            </div>
            {bookKind && (
              <button onClick={() => loadBook(bookKind)} className="ml-auto rounded-md px-2 py-1 text-muted ring-1 ring-line hover:bg-line hover:text-white">
                {t('Aktualisieren')}
              </button>
            )}
          </div>
          {bookError && <p className="mt-2 whitespace-pre-wrap text-down">{bookError}</p>}
          {book && bookKind && <BookList book={book} />}
        </div>
      </div>
    </aside>
  )
}
