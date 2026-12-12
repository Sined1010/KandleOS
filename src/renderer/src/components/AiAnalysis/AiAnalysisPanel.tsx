import { BrainCircuit, ChevronDown, ChevronRight, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { NewAnalysis, RunRequest, Step } from '../../../../main/analysisRun'
import { modelsFor, providerById, serverUrlFor } from '../../../../shared/agents'
import { startLine } from '../../../../shared/analysis/cost'
import type { CoverageRow, MethodId } from '../../../../shared/analysis/coverage'
import { HORIZON_LABEL } from '../../../../shared/analysis/rating'
import { counterLine, headlineOf, plainSentence, shownFor, tally, tallyLine } from '../../../../shared/analysis/simple'
import { locale, t } from '../../../../shared/i18n'
import { fixed, ipcError } from '../../lib/format'
import { PANEL_CLOSE, SIDE_PANEL } from '../../lib/platform'
import { useStore } from '../../store/useStore'
import AdvancedTabs from './AdvancedTabs'
import { METHOD, PART, STEP } from './labels'

const dateTime = (ms: number, dateStyle: 'short' | 'medium' = 'short') => new Date(ms).toLocaleString(locale(), { dateStyle, timeStyle: 'short' })
const GHOST = 'rounded-md bg-bg px-2 py-1 text-muted ring-1 ring-line hover:bg-line hover:text-white disabled:opacity-50'

function Row({ label, text }: { label: string; text: string | null }) {
  if (!text) return null
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-muted">{label}</p>
      <p className="leading-snug text-slate-200">{text}</p>
    </div>
  )
}

/** The own AI analysis (development builds only, PC only): one start button, then a plain sentence; details fold away. */
export default function AiAnalysisPanel({ symbol, open, onClose }: { symbol: string; open: boolean; onClose(): void }) {
  const config = useStore((s) => s.agentsConfig)
  const calibrate = useStore((s) => s.forecastRun.calibrate)
  const [rows, setRows] = useState<CoverageRow[]>([])
  const [step, setStep] = useState<Step | null>(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<NewAnalysis[]>([])
  const [finished, setFinished] = useState<NewAnalysis | null>(null)
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [bilanz, setBilanz] = useState<string | null>(null)
  const [advanced, setAdvanced] = useState(false)
  // Counts the picks that ask the tabs for their report.
  const [toReport, setToReport] = useState(0)
  // Set in „Weitere Analysen“, it applies to every run started here, the simple part's included.
  const [test, setTest] = useState(false)
  const current = useRef(symbol)
  // The chart symbol a run was started for: after a switch the progress row names it.
  const runFor = useRef(symbol)
  const running = step !== null

  useEffect(() => window.api.analysis.onStep(setStep), [])
  useEffect(() => {
    current.current = symbol
    setSaved([])
    setFinished(null)
    setPickedId(null)
    setError('')
    setRows([])
  }, [symbol])

  // `live` drops a late answer for a symbol (or a run) the panel has left meanwhile.
  useEffect(() => {
    if (!open) return
    let live = true
    void window.api.analysis.coverage('rating', [symbol]).then(
      (r) => live && setRows(r),
      () => live && setRows([])
    )
    return () => {
      live = false
    }
  }, [open, symbol])
  useEffect(() => {
    if (!open) return
    let live = true
    void window.api.analysis.list(symbol).then(
      (l) => live && setSaved(l),
      () => {}
    )
    void window.api.analysis.book('live').then(
      (b) => live && setBilanz(tallyLine(tally(b))),
      () => live && setBilanz(null)
    )
    return () => {
      live = false
    }
  }, [open, symbol, running])

  // A picked run counts only while it belongs to this symbol. The simple part always shows a rating with a headline
  // (the newest unless one is picked) and notes a newest one without; the tabs show the picked run of any method.
  const picked = saved.find((a) => a.id === pickedId && a.symbols[0] === symbol)
  const own = shownFor(symbol, finished, saved)
  const pickedShown = !!picked && headlineOf(picked) !== null
  const shown = pickedShown ? picked : own.shown
  const noUse = !pickedShown && own.newest !== own.shown
  const rating = shown?.rating
  const headline = shown && headlineOf(shown)
  if (!open) return null

  const model = modelsFor(config.provider, config.models[config.provider]).deep
  // One run path for the simple part and the tabs; a run of another method goes to the tabs, as a pick does.
  // The result only when it is now on top here; null when it failed, was cancelled, or belongs elsewhere.
  const run = async (req: Omit<RunRequest, 'provider' | 'model'>): Promise<NewAnalysis | null> => {
    // Main saves a run under its own symbol: after a switch it belongs to that list, not to this one.
    const mine = () => current.current === symbol
    runFor.current = symbol
    setError('')
    setPickedId(null)
    setStep('data')
    try {
      const a = await window.api.analysis.run({ ...req, provider: config.provider, model, calibrate, ...(test ? { book: 'test' as const } : {}), ...(config.followUp !== false ? {} : { followUp: false }), ...serverUrlFor(config) })
      // A folder run is listed under its folder, not this symbol: the tabs show it.
      if (mine() && !a.folderId) {
        if (a.method === 'rating') setFinished(a)
        else setPickedId(a.id)
        setSaved((l) => [a, ...l.filter((x) => x.id !== a.id)])
        return a
      }
    } catch (e) {
      if (mine()) setError(ipcError(e))
    } finally {
      setStep(null)
    }
    return null
  }
  const start = () => run({ method: 'rating', symbols: [symbol] })

  const progress = step && (
    <div className="flex flex-1 items-center gap-2">
      <span className="text-slate-200">
        {t(STEP[step])}
        {runFor.current !== symbol && ` (${runFor.current})`}
        {/* http() has no abort signal: the model's answer is waited for (analysisRun.ts). */}
        {(step === 'write' || step === 'fetch') && <span className="block text-[11px] text-muted">{t('Abbrechen wirkt erst, wenn das Modell geantwortet hat')}</span>}
      </span>
      <button onClick={() => void window.api.analysis.cancel()} className={`ml-auto ${GHOST}`}>
        {t('Abbrechen')}
      </button>
    </div>
  )
  const line = (method: MethodId, past: NewAnalysis[]) => startLine(config.provider, model, past, method)
  const modelLine = <p className="text-[11px] leading-snug text-muted">{line('rating', saved)}</p>
  const testNote = test && <p className="text-[11px] text-muted">{t('Test-Lauf (eigenes Buch)')}</p>
  const picker = saved.length > 0 && (
    <select
      value=""
      onChange={(e) => {
        const a = e.target.value === 'newest' ? undefined : saved.find((x) => x.id === e.target.value)
        setPickedId(a?.id ?? null)
        // Without a headline the simple part has nothing to show for it: its report does.
        if (a && !headlineOf(a)) {
          setAdvanced(true)
          setToReport((n) => n + 1)
        }
      }}
      disabled={running}
      className={GHOST}
      aria-label={t('Frühere Analysen ({n})', { n: fixed(saved.length, 0) })}
    >
      <option value="" disabled>
        {t('Frühere Analysen ({n})', { n: fixed(saved.length, 0) })}
      </option>
      <option value="newest">{t('Neueste Bewertung')}</option>
      {saved.map((a) => (
        <option key={a.id} value={a.id}>
          {dateTime(a.createdAt)} · {t(METHOD[a.method])}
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
          {noUse && <p className="leading-snug text-slate-200">{t('Die neueste Analyse ergab keine verwertbare Einschätzung – Details unter „Für Fortgeschrittene“.')}</p>}
          {headline && rating && (
            <>
              <div className="rounded-xl bg-accent/10 p-3.5 ring-1 ring-accent/35">
                <p className="text-[11px] text-accent-soft">
                  {t('KI-Einschätzung')}
                  {shown.book === 'test' && <span className="ml-1.5 rounded bg-bg px-1 text-muted ring-1 ring-line">{t('Test-Lauf (eigenes Buch)')}</span>}
                </p>
                <p className="mt-1 text-lg font-semibold leading-tight text-white">{headline}</p>
                <p className="mt-0.5 text-slate-300">
                  {[rating.horizon && t('Blick auf {horizon}', { horizon: HORIZON_LABEL[rating.horizon]() }), t('Stand {date}', { date: dateTime(shown.asOf * 1000, 'medium') })].filter(Boolean).join(' · ')}
                </p>
              </div>
              <Row label={t('Wichtigster Grund')} text={plainSentence(rating.reason)} />
              <Row label={t('Größtes Risiko')} text={plainSentence(rating.risk)} />
              <Row label={t('Gegenprüfung')} text={counterLine(rating, shown.counter?.failed)} />
              <Row label={t('Bisherige Bilanz')} text={bilanz} />
            </>
          )}
          {headline || noUse ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                {progress || (
                  <button onClick={() => void start()} className={GHOST}>
                    {t('Neu analysieren')}
                  </button>
                )}
                {testNote}
                {picker}
              </div>
              {modelLine}
            </>
          ) : (
            <>
              <p className="leading-snug text-slate-200">{t('Die KI liest Kursverlauf, Schwankungen, die Prognose und Meldungen und fasst zusammen, was diese Daten zeigen.')}</p>
              <div className="rounded-lg bg-bg p-2 ring-1 ring-line">
                <p className="mb-1 font-semibold text-slate-200">{t('Verwendete Daten')}</p>
                {rows.map((r, i) => (
                  <p key={i} className="leading-snug">
                    {r.state === 'full' ? <span className="text-up">✓</span> : <span className="text-down-soft">–</span>} <span className="text-slate-300">{t(PART[r.part])}</span>
                    {r.part === 'benchmark' && r.symbol && <span className="text-muted"> · {r.symbol}</span>}
                    {r.reason && <span className="text-muted"> · {r.reason}</span>}
                  </p>
                ))}
              </div>
              {modelLine}
              {progress || (
                <button onClick={() => void start()} className="w-full rounded-lg bg-brand px-3 py-1.5 font-semibold text-white shadow-glow hover:brightness-110">
                  {t('Analyse starten')}
                </button>
              )}
              {testNote}
              {/* Here no rating run of this symbol exists; a picked run of another method is in the tabs. */}
              {!picked && <p className="text-[11px] text-muted">{t('Noch keine Analyse für {symbol}.', { symbol })}</p>}
              {picker}
            </>
          )}
          {error && <p className="whitespace-pre-wrap text-down">{error}</p>}
          <div className="border-t border-line pt-2 text-[11px] leading-snug text-muted">
            {headline && shown && <p>{t('KI-Einschätzung · {model} über {provider}', { model: shown.model, provider: t(providerById(shown.provider).label) })}</p>}
            <p>{t('KI-erzeugt, kann falsch sein. Keine Anlageberatung und keine auf dich zugeschnittene Empfehlung.')}</p>
          </div>
        </div>

        <button onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced} className="flex w-full items-center gap-1.5 border-t border-line px-3 py-2.5 text-slate-200 hover:bg-line/40">
          {advanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          {t('Für Fortgeschrittene')}
        </button>
        {advanced && <AdvancedTabs symbol={symbol} shown={picked ?? own.newest} toReport={toReport} running={running} test={test} onTest={setTest} onRun={run} line={line} />}
      </div>
    </aside>
  )
}
