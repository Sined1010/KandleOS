import { BrainCircuit, ChevronDown, ChevronRight, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { NewAnalysis, RunRequest } from '../../../../main/analysisRun'
import { localContextOf, modelName, providerName, serverUrlOf } from '../../../../shared/agents'
import { costLine, costText, startLine } from '../../../../shared/analysis/cost'
import type { CoverageRow, MethodId } from '../../../../shared/analysis/coverage'
import { HORIZON_LABEL } from '../../../../shared/analysis/rating'
import { counterLine, dataNote, headlineOf, holdShown, placeOf, plainSentence, replayAsk, runsInView, shownFor, takenOver, tally, tallyLine } from '../../../../shared/analysis/simple'
import { locale, t } from '../../../../shared/i18n'
import { ask } from '../../../../mobile/MessageBox'
import { KEEP_OPEN, useAiRoute, useOwnWay } from '../../../../mobile/aiRoute'
import { goesOn } from '../../../../mobile/remote'
import { beginAiRun, endAiRun, endInView, stepAiRun, useAiRun } from '../../lib/aiRun'
import { useAiLage } from '../../lib/aiLage'
import { fixed, ipcError } from '../../lib/format'
import { useAiChanges } from '../../lib/aiChanges'
import { usePcStatus } from '../../lib/pcStatus'
import { IS_MOBILE, PANEL_CLOSE, SIDE_PANEL } from '../../lib/platform'
import { useStore } from '../../store/useStore'
import { BrandLoader } from '../ForecastLoader'
import AdvancedTabs from './AdvancedTabs'
import AiNeeds, { aiButton, lageText, ownWayNote } from './AiNeeds'
import DataBox from './DataBox'
import ModelField from './ModelField'
import { METHOD, STEP } from './labels'

const dateTime = (ms: number, dateStyle: 'short' | 'medium' = 'short') => new Date(ms).toLocaleString(locale(), { dateStyle, timeStyle: 'short' })
const GHOST = `rounded-md bg-bg px-2 py-1 text-muted ring-1 ring-line hover:bg-line hover:text-white disabled:opacity-50 ${IS_MOBILE ? 'min-h-11' : ''}`

function Row({ label, text }: { label: string; text: string | null }) {
  if (!text) return null
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-muted">{label}</p>
      <p className="leading-snug text-slate-200">{text}</p>
    </div>
  )
}

/** The AI analysis: one start button, then a plain sentence; details fold away. */
export default function AiAnalysisPanel({ symbol, open, setupOpen, replayTime, onSetup, onClose }: {
  symbol: string
  open: boolean
  /** The setup window lies over the panel: once it closes, the panel asks again whether a key is there. */
  setupOpen: boolean
  replayTime?: number
  onSetup(): void
  onClose(): void
}) {
  const config = useStore((s) => s.agentsConfig)
  const calibrate = useStore((s) => s.forecastRun.calibrate)
  // The phone's way (api.ts sets it); the PC window stays at 'none'.
  const { route, asked } = useAiRoute()
  const ai = useAiLage(open, setupOpen)
  // On the phone the lists hold the paired PC's runs too: another PC, or none, starts them over.
  const pcId = usePcStatus((s) => s.pcId)
  const changes = useAiChanges()
  const { lage, model, keys } = ai
  const provider = ai.provider.id
  const finnhubKey = useStore((s) => s.finnhubKey)
  const ready = lage === 'ready' || lage === 'running'
  const ownWay = useOwnWay()
  const [rows, setRows] = useState<CoverageRow[]>([])
  // Counts the model downloads finished here: the coverage is asked again.
  const [modelLoads, setModelLoads] = useState(0)
  // Kept here, not in the data box: closing the panel or a run takes that one down while the download goes on.
  // shortcut: another chart tab still forgets it (a second click joins the same download), a store if that bothers.
  const [download, setDownload] = useState<{ pct: number | null; error: string }>({ pct: null, error: '' })
  const aiRun = useAiRun()
  const { step, symbol: runFor, ended } = aiRun
  const endShows = endInView(aiRun, replayTime)
  const [error, setError] = useState('')
  // Whether `saved` really came: an unreachable PC gives no list, and „Noch keine Analyse“ would be wrong then.
  const [loaded, setLoaded] = useState(false)
  const [saved, setSaved] = useState<NewAnalysis[]>([])
  const [finished, setFinished] = useState<NewAnalysis | null>(null)
  const [pickedId, setPickedId] = useState<string | null>(null)
  // A finished watchlist run: listed under its folder, not under this symbol.
  const [folderRun, setFolderRun] = useState<NewAnalysis | null>(null)
  const [bilanz, setBilanz] = useState<string | null>(null)
  const [advanced, setAdvanced] = useState(false)
  // Counts the picks that ask the tabs for their report.
  const [toReport, setToReport] = useState(0)
  // Set in „Weitere Analysen“, it applies to every run started here, the simple part's included.
  const [test, setTest] = useState(false)
  // PC only: a rating a phone hands over after this waits in the list (holdShown).
  const [since, setSince] = useState(0)
  const current = useRef(symbol)
  // What is being read here: it stays in the list when a phone hands over more than fit into it, until it is deleted.
  const reading = useRef<string[]>([])
  const running = step !== null
  const replay = replayTime !== undefined
  const asOf = replay ? Math.floor(replayTime) : undefined
  // Coverage only knows whole days back: one ask per replay day, not one per step.
  const asOfDay = asOf === undefined ? undefined : Math.floor(asOf / 86400)

  useEffect(() => window.api.analysis.onStep(stepAiRun), [])
  useEffect(() => {
    setSince(Date.now())
    // Read when the panel was closed: „läuft dort vielleicht weiter“ must not stand beside the result that came since. An end not shown yet is set below.
    setError('')
  }, [open, symbol])
  useEffect(() => {
    current.current = symbol
    setSaved([])
    setLoaded(false)
    setFinished(null)
    setPickedId(null)
    setFolderRun(null)
    setError('')
    setRows([])
  }, [symbol, pcId])
  // Shown here, the end of a run leaves the chart's sign. After the reset above: a run may end while another symbol is open.
  useEffect(() => {
    if (!open || ended?.symbol !== symbol || !endShows) return
    setError(ended.error)
    useAiRun.setState({ ended: null })
    // The simple part shows a rating by itself, but outside the replay not one made in it. Any other result is in the
    // tabs, which closing the panel took down.
    const a = ended.result
    if (!a || (a.method === 'rating' && (!a.replay || replay))) return
    if (a.folderId) setFolderRun(a)
    else setPickedId(a.id)
    if (headlineOf(a) !== null) return
    setAdvanced(true)
    setToReport((n) => n + 1)
  }, [open, ended, symbol, endShows]) // eslint-disable-line react-hooks/exhaustive-deps -- replay only matters together with endShows

  // `live` drops a late answer for a symbol (or a run) the panel has left meanwhile.
  useEffect(() => {
    if (!open) return
    let live = true
    void window.api.analysis.coverage('rating', [symbol], asOf).then(
      (r) => live && setRows(r),
      () => live && setRows([])
    )
    return () => {
      live = false
    }
  }, [open, symbol, asOfDay, route, finnhubKey, modelLoads]) // eslint-disable-line react-hooks/exhaustive-deps -- asOf counts per day (asOfDay)
  useEffect(() => {
    if (!open) return
    let live = true
    void window.api.analysis.list(symbol, reading.current).then(
      (l) => {
        if (!live) return
        setSaved(l)
        setLoaded(true)
      },
      // What is there stays readable.
      () => live && setLoaded(false)
    )
    void window.api.analysis.book('live').then(
      (b) => live && setBilanz(tallyLine(tally(b))),
      () => live && setBilanz(null)
    )
    return () => {
      live = false
    }
  }, [open, symbol, running, route, pcId, changes])

  // A picked run counts only while it belongs to this symbol. The simple part always shows a rating with a headline
  // (the newest unless one is picked) and notes a newest one without; the tabs show the picked run of any method.
  // In replay only runs up to the replay time; outside it a replay run is listed but never the headline on its own.
  const view = runsInView(saved, replayTime)
  const picked = view.listed.find((a) => a.id === pickedId && a.symbols[0] === symbol)
  // The finished run is in `saved` too (run() adds it): the same rule decides whether it may be the headline.
  const forHeadline = IS_MOBILE ? view.forHeadline : holdShown(view.forHeadline, since)
  const own = shownFor(symbol, forHeadline.find((a) => a.id === finished?.id) ?? null, forHeadline, replayTime !== undefined)
  const pickedShown = !!picked && headlineOf(picked) !== null
  const shown = pickedShown ? picked : own.shown
  const noUse = !pickedShown && own.newest !== own.shown
  reading.current = [shown?.id, own.newest?.id, pickedId].filter((id) => typeof id === 'string')
  const rating = shown?.rating
  const headline = shown && headlineOf(shown)
  // On the phone „Noch keine Analyse“ means none of any method.
  const none = loaded && !(IS_MOBILE && saved.length > 0)
  if (!open) return null

  // One run path for the simple part and the tabs; a run of another method goes to the tabs, as a pick does.
  // The result only when it is now on top here; null when it failed, was cancelled, or belongs elsewhere.
  // `past` gives the cost in the replay question (a watchlist's runs are listed under its folder).
  const run = async (req: Omit<RunRequest, 'provider' | 'model'>, past = saved): Promise<NewAnalysis | null> => {
    // The start buttons are off or hidden then.
    if (lage !== 'ready') return null
    // The own way skips the question but still sends the replay request, so ownRun refuses it before any paid call. On the PC way a route flip during the question stops the run.
    const replayHere = replay && !ownWay
    const routeThen = useAiRoute.getState().route
    const question = replayHere ? replayAsk(provider, model, costText(provider, model, past, req.method)) : null
    if (question && (!(await ask(question, t('Starten'))) || useAiRoute.getState().route !== routeThen)) return null
    // Main saves a run under its own symbol: after a switch it belongs to that list, not to this one.
    const mine = () => current.current === symbol
    // A second tap before the button is gone: its refusal would end the first run's progress here.
    if (useAiRun.getState().step) return null
    setError('')
    setPickedId(null)
    setFolderRun(null)
    setSince(Date.now())
    beginAiRun(symbol)
    try {
      const a = await window.api.analysis.run({ ...req, provider, model, calibrate, ...(asOf !== undefined && replay ? { asOf, book: 'replay' as const } : test ? { book: 'test' as const } : {}), ...(config.followUp !== false ? {} : { followUp: false }), ...(!ownWay && { ...serverUrlOf(config), localContext: localContextOf(config) }) }, route)
      endAiRun(a)
      // A folder run is listed under its folder, not this symbol: the tabs show it.
      if (mine() && !a.folderId) {
        if (a.method === 'rating') setFinished(a)
        else setPickedId(a.id)
        setSaved((l) => [a, ...l.filter((x) => x.id !== a.id)])
        return a
      }
    } catch (e) {
      endAiRun(ipcError(e), goesOn(e))
    }
    return null
  }
  const start = () => run({ method: 'rating', symbols: [symbol] })

  const progress = step && (
    <div className="flex flex-col items-center gap-2.5 px-2 pb-2 pt-6 text-center">
      <div className="mb-3">
        <BrandLoader />
      </div>
      <p role="status" className="text-sm font-semibold text-white">
        {t(STEP[step])}
        {runFor && runFor !== symbol && ` (${runFor})`}
      </p>
      <p className="text-[11px] leading-snug text-muted">{ownWay ? t('App während der Analyse offen lassen. Den Chart kannst du weiter benutzen.') : t('Läuft im Hintergrund weiter, auch wenn du zum Chart zurückgehst.')}</p>
      <div className="flex gap-2">
        <button onClick={onClose} className={`${GHOST} text-accent-soft!`}>
          {t('Zurück zum Chart')}
        </button>
        <button
          onClick={() => {
            useAiRun.setState({ cancelled: true })
            void window.api.analysis.cancel()
          }}
          disabled={aiRun.cancelled}
          className={GHOST}
        >
          {t('Abbrechen')}
        </button>
      </div>
      {/* http() has no abort signal: the model's answer is waited for (analysisRun.ts). */}
      {step && ['fetch', 'write', 'counter', 'revise', 'lessons'].includes(step) && <p className="text-[11px] text-muted">{t('Abbrechen wirkt erst, wenn das Modell geantwortet hat')}</p>}
    </div>
  )
  const line = (method: MethodId, past: NewAnalysis[]) => startLine(provider, model, past, method)
  const loadModel = async () => {
    setDownload({ pct: 0, error: '' })
    const stop = window.api.onForecastProgress((pct) => setDownload({ pct, error: '' }))
    try {
      await window.api.loadModel()
      setDownload({ pct: null, error: '' })
      setModelLoads((n) => n + 1)
    } catch (e) {
      setDownload({ pct: null, error: ipcError(e) })
    } finally {
      stop()
    }
  }
  const dataBox = (title: string) => <DataBox title={title} rows={rows} {...download} onLoad={() => void loadModel()} />
  // The phone only names the model (chosen on the PC or in its own settings); while the PC is away it does not know it.
  const modelLine = !IS_MOBILE ? (
    <ModelField keys={keys} checking={lage === 'checking'} disabled={running} info={costLine(provider, model, saved, 'rating')} onSetup={onSetup} />
  ) : ownWay ? (
    ready && (
      <>
        {!asked.includes(provider) && !running && <p className="leading-snug text-slate-300">{t('Das Symbol, die gezeigten Daten und frühere Ergebnisse gehen an {provider}. Die Kosten laufen über deinen eigenen API-Key.', { provider: providerName(provider, model) })}</p>}
        <div className="text-[11px] leading-snug text-muted">
          <p>{modelName(model)} · {costLine(provider, model, saved, 'rating')}</p>
          {ownWayNote(ai) ? <p className="text-amber-200">{ownWayNote(ai)}</p> : <p>{t('Rechnet auf diesem Handy')}</p>}
        </div>
      </>
    )
  ) : (
    (ready || lage === 'noKey') && (
      <>
        <p className="text-[11px] leading-snug text-muted">{line('rating', saved)}</p>
        {route !== 'none' && <p className="text-[11px] text-muted">{t('Rechnet auf deinem PC')}</p>}
      </>
    )
  )
  const needs =
    !ready &&
    (!IS_MOBILE && lage === 'noKey' ? (
      <button onClick={onSetup} className="w-full rounded-lg bg-brand px-3 py-1.5 font-semibold text-white shadow-glow hover:brightness-110">
        {t('API-Key für {provider} eintragen', { provider: t(ai.provider.label) })}
      </button>
    ) : (
      <div className="rounded-lg bg-bg p-2 ring-1 ring-line">
        <AiNeeds ai={ai} onSetup={onSetup} onClose={onClose} />
      </div>
    ))
  // Under the start button of the phone's own run.
  const ownNote = ownWay && lage === 'ready' && (
    <>
      <p className="text-[11px] leading-snug text-muted">{t(KEEP_OPEN)}</p>
      <button onClick={onSetup} className={aiButton(true)}>
        {t('Einrichtung ändern')}
      </button>
    </>
  )
  const testNote = test && !replay && <p className="text-[11px] text-muted">{t('Test-Lauf (eigenes Buch)')}</p>
  const replayNote = replay && <p className="text-[11px] leading-snug text-muted">{t('Replay-Analyse: nur ein Rückblick (Backtest). Mit einem Cloud-Modell kostet sie trotzdem echtes Geld.')}</p>
  const listed = view.listed
  const placed = IS_MOBILE ? placeOf(listed) : takenOver
  const picker = listed.length > 0 && (
    <select
      value=""
      onChange={(e) => {
        const a = e.target.value === 'newest' ? undefined : listed.find((x) => x.id === e.target.value)
        setPickedId(a?.id ?? null)
        if (!a) setSince(Date.now())
        setFolderRun(null)
        // Without a headline the simple part has nothing to show for it: its report does.
        if (a && !headlineOf(a)) {
          setAdvanced(true)
          setToReport((n) => n + 1)
        }
      }}
      disabled={running}
      className={GHOST}
      aria-label={t('Frühere Analysen ({n})', { n: fixed(listed.length, 0) })}
    >
      <option value="" disabled>
        {t('Frühere Analysen ({n})', { n: fixed(listed.length, 0) })}
      </option>
      <option value="newest">{t('Neueste Bewertung')}</option>
      {listed.map((a) => (
        <option key={a.id} value={a.id}>
          {dateTime(a.createdAt)} · {t(METHOD[a.method])}
          {a.replay && !replay && ` · ${t('Replay')}`}
          {placed(a)}
        </option>
      ))}
    </select>
  )

  return (
    <aside className={`${SIDE_PANEL} flex flex-col text-xs`} onPointerDown={(e) => e.stopPropagation()} aria-label={t('KI-Analyse')}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <BrainCircuit size={16} className="text-accent" />
        <span className="font-semibold text-white">{t('KI-Analyse')}</span>
        <span className="truncate text-muted">{symbol}</span>
        <button onClick={onClose} className={PANEL_CLOSE} aria-label={t('Schließen')}>
          <X size={15} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-2.5 p-3">
          {noUse && <p className="leading-snug text-slate-200">{t('Die neueste Analyse ergab keine verwertbare Einschätzung – Details unter „Erweitert“.')}</p>}
          {headline && rating && (
            <>
              {shown.replay && <p className="text-[11px] leading-snug text-muted">{t('Das Modell kann spätere Ereignisse kennen.')}</p>}
              <div className="rounded-xl bg-accent/10 p-3.5 ring-1 ring-accent/35">
                <p className="break-words text-[11px] text-accent-soft">
                  {t('KI-Einschätzung von {model}', { model: modelName(shown.model) })}
                  {!IS_MOBILE && takenOver(shown)}
                  {shown.book === 'test' && <span className="ml-1.5 rounded bg-bg px-1 text-muted ring-1 ring-line">{t('Test-Lauf (eigenes Buch)')}</span>}
                </p>
                <p className="mt-1 text-lg font-semibold leading-tight text-white">{headline}</p>
                <p className="mt-0.5 text-slate-300">
                  {[rating.horizon && t('Blick über {horizon}', { horizon: HORIZON_LABEL[rating.horizon]() }), shown.replay ? t('Stand im Replay: {date}', { date: dateTime(shown.asOf * 1000, 'medium') }) : t('Stand {date}', { date: dateTime(shown.asOf * 1000, 'medium') })].filter(Boolean).join(' · ')}
                </p>
              </div>
              <Row label={t('Wichtigster Grund')} text={plainSentence(rating.reason)} />
              <Row label={t('Größtes Risiko')} text={plainSentence(rating.risk)} />
              <Row label={t('Gegenprüfung')} text={counterLine(rating, shown.counter?.failed)} />
              {/* The live book holds results after the replay time. */}
              {!replay && <Row label={t('Bisherige Bilanz')} text={bilanz} />}
            </>
          )}
          {headline || noUse ? (
            <>
              {progress || dataBox(t('Daten für die nächste Analyse'))}
              {modelLine}
              {replayNote}
              {needs}
              <div className="flex flex-wrap items-center gap-1.5">
                {!progress && !needs && (
                  <button onClick={() => void start()} className={GHOST}>
                    {t('Neu analysieren')}
                  </button>
                )}
                {testNote}
                {picker}
              </div>
              {ownNote}
            </>
          ) : (
            <>
              {progress || dataBox(t('Verwendete Daten'))}
              {modelLine}
              {replayNote}
              {needs ||
                (!progress && (
                  <>
                    {!ownWay && <p className="text-[11px] leading-snug text-slate-300">{dataNote(provider, model, serverUrlOf(config).serverUrl)}</p>}
                    <button onClick={() => void start()} className={`w-full rounded-lg bg-brand px-3 py-1.5 font-semibold text-white shadow-glow hover:brightness-110 ${IS_MOBILE ? 'min-h-11' : ''}`}>
                      {t('Analyse starten')}
                    </button>
                  </>
                ))}
              {ownNote}
              {testNote}
              {/* Here no rating run of this symbol exists; a picked run of another method is in the tabs. */}
              {none && !picked && !progress && <p className="text-[11px] leading-snug text-muted">{t('Noch keine Analyse für {symbol}.', { symbol })} {ownWay ? t('Die KI liest Kursverlauf, Schwankungen und Meldungen und fasst zusammen, was diese Daten zeigen.') : t('Die KI liest Kursverlauf, Schwankungen, die Prognose und Meldungen und fasst zusammen, was diese Daten zeigen.')}</p>}
              {picker}
            </>
          )}
          {error && <p role="alert" className="whitespace-pre-wrap text-down">{error}</p>}
          <div className="border-t border-line pt-2 text-[11px] leading-snug text-muted">
            {headline && shown && <p>{t('KI-Einschätzung · {model} über {provider}', { model: modelName(shown.model), provider: providerName(shown.provider, shown.model) })}</p>}
            <p>{t('KI-erzeugt, kann falsch sein. Keine Anlageberatung und keine auf dich zugeschnittene Empfehlung.')}</p>
          </div>
        </div>

        <button onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced} className={`flex w-full items-center gap-1.5 border-t border-line px-3 py-2.5 text-slate-200 hover:bg-line/40${IS_MOBILE ? ' min-h-11' : ''}`}>
          {advanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          {t('Erweitert')}
        </button>
        {advanced && <AdvancedTabs symbol={symbol} shown={(folderRun && runsInView([folderRun], replayTime).listed[0]) ?? picked ?? own.newest} toReport={toReport} running={running} none={none} pick={IS_MOBILE && listed.length > 0} notReady={lageText(ai)} test={test} onTest={setTest} onRun={run} line={line} replayTime={replayTime} modelLoads={modelLoads} onLive={(b) => setBilanz(tallyLine(tally(b)))} />}
      </div>
    </aside>
  )
}
