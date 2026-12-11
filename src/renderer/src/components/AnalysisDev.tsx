import { BrainCircuit, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { NewAnalysis, Step } from '../../../main/analysisRun'
import { modelsFor, providerById, serverUrlFor } from '../../../shared/agents'
import type { CoverageRow, MethodId } from '../../../shared/analysis/coverage'
import { locale, msg, t } from '../../../shared/i18n'
import { ipcError } from '../lib/format'
import { renderMarkdown } from '../lib/markdown'
import { PANEL_CLOSE, SIDE_PANEL } from '../lib/platform'
import { useStore } from '../store/useStore'

/** Opens the panel (from the analysis tab, whose menu closes meanwhile); ChartArea holds the open state. */
export const OPEN_ANALYSIS_DEV = 'kandleos:analysis-dev'

const METHODS: [MethodId, string][] = [
  ['technical', msg('Technik')],
  ['risk', msg('Risiko')],
  ['compare', msg('Vergleich')]
]
const STEP: Record<Step, string> = { data: msg('Daten holen …'), compute: msg('Rechnen …'), write: msg('Modell schreibt …'), check: msg('Zahlen prüfen …') }
const PART: Record<CoverageRow['part'], string> = { candles: msg('Kurse'), benchmark: msg('Vergleichsindex'), events: msg('Insider und Meldungen'), riskFree: msg('Risikofreier Zins') }
const STATE: Record<CoverageRow['state'], [string, string]> = {
  full: [msg('vorhanden'), 'text-up'],
  partial: [msg('teilweise'), 'text-amber-300'],
  none: [msg('fehlt'), 'text-down-soft']
}

/**
 * The own AI analysis while it is built (stage 1a): development builds only, PC only. Method, coverage, start,
 * progress, report with its sources and the figure check. The full screens come with stage 1d.
 */
export default function AnalysisDev({ symbol, open, onClose }: { symbol: string; open: boolean; onClose: () => void }) {
  const config = useStore((s) => s.agentsConfig)
  const [method, setMethod] = useState<MethodId>('technical')
  const [others, setOthers] = useState('')
  const [rows, setRows] = useState<CoverageRow[]>([])
  const [step, setStep] = useState<Step | null>(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<NewAnalysis[]>([])
  const [shownId, setShownId] = useState<string | null>(null)

  useEffect(() => window.api.analysis.onStep(setStep), [])

  const symbols = useMemo(() => {
    const extra = others.toUpperCase().split(/[\s,;]+/).filter(Boolean)
    return method === 'compare' ? [...new Set([symbol, ...extra])].slice(0, 5) : [symbol]
  }, [method, others, symbol])

  useEffect(() => {
    if (!open) return
    let live = true
    void window.api.analysis.coverage(method, symbols).then((r) => live && setRows(r)).catch(() => live && setRows([]))
    return () => {
      live = false
    }
  }, [open, method, symbols])

  const running = step !== null
  useEffect(() => {
    if (!open || running) return
    let live = true
    void window.api.analysis.list(symbol).then((l) => live && setSaved(l)).catch(() => {})
    return () => {
      live = false
    }
  }, [open, symbol, running])
  useEffect(() => setShownId(null), [symbol])

  const shown = saved.find((a) => a.id === shownId) ?? saved[0]
  const html = useMemo(() => (shown ? renderMarkdown(shown.report) : ''), [shown])
  if (!open) return null

  const provider = providerById(config.provider)
  const model = modelsFor(config.provider, config.models[config.provider]).deep
  const start = async () => {
    setError('')
    setStep('data')
    try {
      const a = await window.api.analysis.run({ method, symbols, provider: config.provider, model, ...serverUrlFor(config) })
      setSaved((l) => [a, ...l.filter((x) => x.id !== a.id)])
      setShownId(a.id)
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
          {running ? (
            <div className="flex items-center gap-2">
              <span className="text-slate-200">
                {t(STEP[step])}
                {/* http() has no abort signal: the model's answer is waited for (analysisRun.ts). */}
                {step === 'write' && <span className="block text-[11px] text-muted">{t('Abbrechen wirkt erst, wenn das Modell geantwortet hat')}</span>}
              </span>
              <button onClick={() => void window.api.analysis.cancel()} className="ml-auto rounded-md px-2 py-1 text-muted ring-1 ring-line hover:bg-line hover:text-white">
                {t('Abbrechen')}
              </button>
            </div>
          ) : (
            <button
              onClick={() => void start()}
              disabled={method === 'compare' && symbols.length < 2}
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
              <p className="mt-2 text-[11px] text-muted">
                {t('KI-Einschätzung · {model} über {provider}', { model: shown.model, provider: t(providerById(shown.provider).label) })}
              </p>
              <p className={`text-[11px] ${shown.check.untagged || shown.check.mismatched ? 'text-amber-300' : 'text-muted'}`}>
                {t('Zahlen ohne Kennung: {u} · abweichend: {m}', { u: shown.check.untagged, m: shown.check.mismatched })}
              </p>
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
          </div>
        )}
      </div>
    </aside>
  )
}
