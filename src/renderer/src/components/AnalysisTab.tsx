import { BrainCircuit, ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { analysisLage, modelName, providerById, providerName } from '../../../shared/agents'
import { locale, t } from '../../../shared/i18n'
import { useAiRoute, useOwnWay } from '../../../mobile/aiRoute'
import { useAiChanges } from '../lib/aiChanges'
import { useAiLage } from '../lib/aiLage'
import { usePcStatus } from '../lib/pcStatus'
import { IS_MOBILE } from '../lib/platform'
import { useStore } from '../store/useStore'
import { useRun } from './AgentsPanel'
import AiNeeds, { aiButton, ownWayNote } from './AiAnalysis/AiNeeds'

/** Opens the AI analysis panel (from this tab, whose menu closes meanwhile, or the KI button); ChartArea holds the open state. */
export const OPEN_AI_ANALYSIS = 'kandleos:analysis'

type Status = Awaited<ReturnType<typeof window.api.agents.status>>
type Saved = Awaited<ReturnType<typeof window.api.agents.results>>
type Job = Awaited<ReturnType<typeof window.api.agents.job>>

/**
 * The KI menu's "KI-Analyse" tab: the own analysis with its state and the way into its panel, below it one row for
 * TradingAgents. Asks once when shown (and when the phone's link changes), never in a loop.
 */
export default function AnalysisTab({ symbol, onOpenAnalysis, onSetup, onClose }: {
  symbol: string
  onOpenAnalysis(): void
  onSetup(): void
  onClose(): void
}) {
  const config = useStore((s) => s.agentsConfig)
  const pcState = usePcStatus((s) => s.state)
  const pcId = usePcStatus((s) => s.pcId)
  const changes = useAiChanges()
  // A run this window started: also while it still prepares (daily forecast, model download), before the PC knows it.
  const own = useRun((s) => s.running)
  const [status, setStatus] = useState<Status | null>(null)
  const [keys, setKeys] = useState<Record<string, boolean>>({})
  const [saved, setSaved] = useState<Saved>([])
  const [job, setJob] = useState<Job | null>(null)
  const ai = useAiLage(true)
  const { lage, provider: aiProvider, model } = ai
  const savedRuns = useAiRoute((s) => s.savedRuns)
  const ownWay = useOwnWay()
  const note = ownWay ? ownWayNote(ai) : ''
  // undefined until the list has come (or when it cannot, as with the PC off and no copy): then nothing is said about it.
  const [lastAt, setLastAt] = useState<number | null | undefined>(undefined)
  const ready = lage === 'ready'
  // Without a key the phone's saved analyses are still there to read.
  const listed = ready || lage === 'ownNoKey'
  // Not for runs a phone handed over: the line would blink.
  useEffect(() => setLastAt(undefined), [symbol, listed, pcState, pcId])
  useEffect(() => {
    let live = true
    if (listed)
      void window.api.analysis.list(symbol).then(
        (l) => live && setLastAt(l.length ? Math.max(...l.map((a) => a.createdAt)) : null),
        () => {}
      )
    return () => {
      live = false
    }
  }, [symbol, listed, pcState, pcId, changes])

  useEffect(() => {
    let live = true
    const stop = () => {
      live = false
    }
    const api = window.api.agents
    // Another value's analysis must never stand under this name.
    setSaved([])
    if (IS_MOBILE && pcState === 'none') return stop
    const results = api.results(symbol).catch(() => [] as Saved)
    // A PC that is off still leaves the phone's copy of the saved analyses.
    if (IS_MOBILE && pcState !== 'online') {
      void results.then((s) => live && setSaved(s))
      return stop
    }
    // All at once, so the tab never shows a half-known state (e.g. "no key" or "no analysis yet" too early).
    void Promise.all([
      api.status(),
      api.keys().catch(() => ({}) as Record<string, boolean>),
      api.job().catch(() => null),
      results
    ])
      .then(([s, k, j, r]) => {
        if (!live) return
        setKeys(k)
        setJob(j)
        setSaved(r)
        setStatus(s)
      })
      .catch(() => {})
    return stop
  }, [symbol, pcState])

  const provider = providerById(config.provider)
  const agents = analysisLage({
    mobile: IS_MOBILE,
    pc: pcState,
    installed: status?.installed,
    hasKey: !provider.keyEnv || !!keys[provider.id],
    running: !!own || !!job?.running
  })
  // The row says where TradingAgents stands; its panel explains the rest, sets it up and keeps the saved reports.
  const reports = saved.length ? t('Berichte zu {symbol}: {n}', { symbol, n: saved.length }) : ''
  const started = own ? Date.now() - own.started : job?.running ? job.now - job.running.started : 0
  const state = {
    pair: t('Rechnet auf deinem PC'),
    pcOff: t('PC nicht erreichbar'),
    checking: t('Prüfe …'),
    notInstalled: t('Nicht eingerichtet'),
    noKey: t('API-Key fehlt'),
    running: t('Analyse läuft seit {n} Min.', { n: Math.max(1, Math.round(started / 60000)) }),
    ready: t('Eingerichtet')
  }[agents]
  const openAi = () => {
    onClose()
    window.dispatchEvent(new Event(OPEN_AI_ANALYSIS))
  }

  return (
    <div>
      <div className="flex items-start gap-2 px-1 pb-2">
        <BrainCircuit size={14} className="mt-0.5 shrink-0 text-indigo-300" />
        <span>
          <span className="font-semibold text-slate-200">{t('KI-Analyse')}</span>
          <span className="block text-[11px] leading-snug text-muted">
            {ownWay ? t('Wertet Kurs, Schwankungen, Firmenzahlen und Meldungen aus. Dauert einige Minuten.') : t('Wertet Kurs, Schwankungen, Prognose, Firmenzahlen und Meldungen aus. Dauert einige Minuten.')}
          </span>
        </span>
      </div>
      <div className="rounded-lg bg-bg p-2 ring-1 ring-line">
        {lage === 'running' ? (
          <>
            <p className="text-slate-200">{t('Analyse läuft')}</p>
            <button onClick={openAi} className={aiButton()}>
              {t('Ansehen')}
            </button>
          </>
        ) : ready ? (
          <>
            {note && <p className="mb-2 text-amber-200">{note}</p>}
            <p className="text-slate-200">{providerName(aiProvider.id, model)}</p>
            <p className="text-[11px] leading-snug text-muted">
              {/* The note above already says where. */}
              {[modelName(model), IS_MOBILE && !note && (ownWay ? t('Rechnet auf diesem Handy') : t('Rechnet auf deinem PC'))].filter(Boolean).join(' · ')}
            </p>
            <p className="text-[11px] leading-snug text-muted">
              {lastAt === undefined ? '\u00a0' : lastAt === null ? t('Noch keine Analyse zu {symbol}', { symbol }) : t('Letzte Analyse zu {symbol}: {date}', { symbol, date: new Date(lastAt).toLocaleDateString(locale()) })}
            </p>
            <button onClick={openAi} className={aiButton()}>
              {t('Analyse öffnen')}
            </button>
            {(!IS_MOBILE || ownWay) && (
              <button onClick={onSetup} className={aiButton(true)}>
                {t('Einrichtung ändern')}
              </button>
            )}
          </>
        ) : (
          <>
            <AiNeeds ai={ai} onSetup={onSetup} onClose={onClose} />
            {/* The saved analyses need no key; a paired phone may have copies of the PC's, of any value. */}
            {(lage === 'noKey' || (lage === 'ownNoKey' && (lastAt || savedRuns || pcState !== 'none'))) && (
              <button onClick={openAi} className={aiButton(true)}>
                {t('Analyse öffnen')}
              </button>
            )}
          </>
        )}
      </div>
      <button
        onClick={onOpenAnalysis}
        className={`mt-3 flex w-full items-center gap-1.5 border-t border-line px-1 pt-2 text-left hover:text-white ${IS_MOBILE ? 'min-h-11' : ''}`}
      >
        <span className="flex-1">
          <span className="block text-slate-200">{t('Alternative: TradingAgents')}</span>
          <span className="block text-[11px] leading-snug text-muted">{[state, reports].filter(Boolean).join(' · ')}</span>
        </span>
        <ChevronRight size={13} className="shrink-0 text-muted" />
      </button>
    </div>
  )
}
