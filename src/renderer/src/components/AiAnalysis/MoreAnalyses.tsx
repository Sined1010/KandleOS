import { useEffect, useMemo, useRef, useState } from 'react'
import type { NewAnalysis, RunRequest } from '../../../../main/analysisRun'
import type { CoverageRow, MethodId } from '../../../../shared/analysis/coverage'
import { listBlocked, peersFor, type PeerList } from '../../../../shared/analysis/peerList'
import { runsInView } from '../../../../shared/analysis/simple'
import { WATCH_MAX, WATCH_MIN } from '../../../../shared/analysis/watchlist'
import { locale, msg, t } from '../../../../shared/i18n'
import { useAiRoute } from '../../../../mobile/aiRoute'
import { fixed } from '../../lib/format'
import { IS_MOBILE } from '../../lib/platform'
import { useStore } from '../../store/useStore'
import { METHOD, PART } from './labels'
import PeerPicker from './PeerPicker'

// The rating is the simple part's own run.
const METHODS: MethodId[] = ['technical', 'risk', 'compare', 'watchlist', 'scenarios', 'profile', 'quarter', 'filing', 'peers', 'balance', 'valuation', 'thesis']
// A thesis review checks the report of one of these.
const REVIEWABLE: MethodId[] = ['technical', 'risk', 'compare', 'scenarios', 'balance', 'valuation']
// These methods have no tool that fits them.
const NO_FOLLOW_UP: MethodId[] = ['thesis', 'scenarios', 'watchlist', 'profile', 'quarter', 'peers', 'balance', 'valuation']
const STATE: Record<CoverageRow['state'], [string, string]> = {
  full: [msg('vorhanden'), 'text-up'],
  partial: [msg('teilweise'), 'text-amber-300'],
  none: [msg('fehlt'), 'text-down-soft']
}
const CHIP = (on: boolean) => `rounded-md px-2 py-1 ${on ? 'bg-accent/14 text-accent-soft' : 'text-muted hover:bg-line hover:text-white'}`
const FIELD = 'w-full rounded-md bg-bg px-1.5 py-1 text-slate-200 outline-none ring-1 ring-line'
const dateOf = (sec: number) => new Date(sec * 1000).toLocaleDateString(locale())
const dateTime = (ms: number) => new Date(ms).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' })

/** The other methods with their inputs; a watchlist run is listed under its folder, and picking one shows it. */
export default function MoreAnalyses({ symbol, running, test, onTest, onRun, onShow, line, replayTime }: { symbol: string; running: boolean; test: boolean; onTest(on: boolean): void; onRun(req: Omit<RunRequest, 'provider' | 'model'>, past: NewAnalysis[]): void; onShow(a: NewAnalysis): void; line(method: MethodId, past: NewAnalysis[]): string; replayTime?: number }) {
  const followUpOn = useStore((s) => s.agentsConfig.followUp !== false)
  const folders = useStore((s) => s.folders)
  const route = useAiRoute((s) => s.route)
  // The phone's own run has no forecast model.
  const pcOnly = IS_MOBILE && route === 'own'
  const [chosen, setMethod] = useState<MethodId>('technical')
  const replay = replayTime !== undefined
  const asOf = replay ? Math.floor(replayTime) : undefined
  // Coverage only knows whole days back: one ask per replay day, not one per step.
  const asOfDay = asOf === undefined ? undefined : Math.floor(asOf / 86400)
  // A thesis review keeps its source's cut-off, so there is none in replay (also when it was chosen before).
  const method = replay && chosen === 'thesis' ? 'technical' : chosen
  const [others, setOthers] = useState('')
  const [folderId, setFolderId] = useState('')
  const [rows, setRows] = useState<CoverageRow[]>([])
  // The picker's list; it knows the value it was made for, so a list of another value is never used.
  const [peerList, setPeerList] = useState<PeerList | null>(null)
  const [sourceId, setSourceId] = useState<string | null>(null)
  const [saved, setSaved] = useState<NewAnalysis[]>([])
  const [folderRuns, setFolderRuns] = useState<NewAnalysis[]>([])
  // The folder's runs before a watchlist run started: the one not among them afterwards is its result.
  const before = useRef<{ folder: string; ids: Set<string> } | null>(null)

  const folder = folders.find((f) => f.id === folderId) ?? folders.find((f) => f.symbols.includes(symbol)) ?? folders[0]
  const symbols = useMemo(() => {
    if (method === 'watchlist') return folder?.symbols ?? []
    const extra = others.toUpperCase().split(/[\s,;]+/).filter(Boolean)
    return method === 'compare' ? [...new Set([symbol, ...extra])].slice(0, 5) : [symbol]
  }, [method, others, symbol, folder])

  useEffect(() => setSourceId(null), [symbol])
  useEffect(() => {
    let live = true
    void window.api.analysis.coverage(method, symbols, asOf).then(
      (r) => live && setRows(r),
      () => live && setRows([])
    )
    return () => {
      live = false
    }
  }, [method, symbols, asOfDay, route]) // eslint-disable-line react-hooks/exhaustive-deps -- asOf counts per day (asOfDay)
  useEffect(() => {
    if (running) return
    let live = true
    void window.api.analysis.list(symbol).then(
      (l) => live && setSaved(l),
      () => live && setSaved([])
    )
    return () => {
      live = false
    }
  }, [symbol, running, route])
  const folderKey = method === 'watchlist' ? folder?.id : undefined
  useEffect(() => {
    if (!folderKey || running) return
    let live = true
    void window.api.analysis.listFolder(folderKey).then(
      (l) => {
        if (!live) return
        setFolderRuns(l)
        const known = before.current
        before.current = null
        const fresh = known?.folder === folderKey && l.find((a) => !known.ids.has(a.id))
        if (fresh) onShow(fresh)
      },
      () => live && setFolderRuns([])
    )
    return () => {
      live = false
    }
  }, [folderKey, running, route]) // eslint-disable-line react-hooks/exhaustive-deps -- onShow is a new function each render

  const reviewable = saved.filter((a) => a.raw && REVIEWABLE.includes(a.method))
  const needsSource = method === 'thesis' && !reviewable.some((a) => a.id === sourceId)
  const noScenarios = pcOnly && method === 'scenarios'
  const blocked = running || noScenarios || (method === 'compare' && symbols.length < 2) || (method === 'watchlist' && (!folder || symbols.length < WATCH_MIN || symbols.length > WATCH_MAX)) || needsSource || (method === 'peers' && listBlocked(peerList, symbol))
  const shownFolderRuns = runsInView(folderRuns, replayTime).listed
  const start = () => {
    if (method === 'watchlist' && folder) before.current = { folder: folder.id, ids: new Set(folderRuns.map((a) => a.id)) }
    onRun(
      {
        method,
        symbols,
        ...(method === 'thesis' && sourceId ? { sourceId } : {}),
        ...(method === 'watchlist' && folder ? { folderId: folder.id } : {}),
        ...(method === 'peers' && peersFor(peerList, symbol) ? { peers: peersFor(peerList, symbol) } : {})
      },
      method === 'watchlist' ? folderRuns : saved
    )
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={t('Methode')}>
        {(replay ? METHODS.filter((id) => id !== 'thesis') : METHODS).map((id) => (
          <button key={id} role="radio" aria-checked={method === id} disabled={running} onClick={() => setMethod(id)} className={CHIP(method === id)}>
            {t(METHOD[id])}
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
          <select value={folder?.id ?? ''} onChange={(e) => setFolderId(e.target.value)} disabled={running} className={FIELD} aria-label={t('Ordner')}>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} · {t('{n} Werte', { n: fixed(f.symbols.length, 0) })}
              </option>
            ))}
          </select>
          {symbols.length > WATCH_MAX && <p className="text-muted">{t('Höchstens {n} Werte – den Ordner aufteilen', { n: fixed(WATCH_MAX, 0) })}</p>}
          {symbols.length < WATCH_MIN && <p className="text-muted">{t('Mindestens {n} Werte nötig', { n: fixed(WATCH_MIN, 0) })}</p>}
        </>
      )}
      {method === 'peers' && <PeerPicker symbol={symbol} asOf={asOf} asOfDay={asOfDay} disabled={running} list={peerList} onList={setPeerList} />}
      {method === 'thesis' && (
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={t('Thesen-Prüfung')}>
          {reviewable.length === 0 && <p className="text-muted">{t('Erst eine Analyse dieses Werts erstellen')}</p>}
          {reviewable.map((a) => (
            <button key={a.id} role="radio" aria-checked={sourceId === a.id} disabled={running} onClick={() => setSourceId(a.id)} className={CHIP(sourceId === a.id)}>
              {t(METHOD[a.method])} · {dateOf(a.asOf)}
              {a.replay && ` · ${t('Replay')}`}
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
      {/* A replay run goes to the replay book. */}
      {!replay && (
        <label className="flex items-center gap-2 text-slate-300" data-hint={t('Läufe gehen in ein eigenes Test-Buch und liefern den Live-Läufen nie Lehren.')} aria-description={t('Läufe gehen in ein eigenes Test-Buch und liefern den Live-Läufen nie Lehren.')}>
          <input type="checkbox" checked={test} disabled={running} onChange={(e) => onTest(e.target.checked)} />
          {t('Test-Lauf (eigenes Buch)')}
        </label>
      )}
      {!NO_FOLLOW_UP.includes(method) && <p className="text-[11px] text-muted">{followUpOn ? t('Nachholen: an (Einstellungen)') : t('Nachholen: aus (Einstellungen)')}</p>}
      {/* Watchlist runs are listed under their folder, not this symbol. */}
      <p className="text-[11px] leading-snug text-muted">{line(method, method === 'watchlist' ? folderRuns : saved)}</p>
      {replay && <p className="text-[11px] leading-snug text-muted">{t('Replay-Analyse: nur ein Rückblick (Backtest). Mit einem Cloud-Modell kostet sie trotzdem echtes Geld.')}</p>}
      {noScenarios && <p className="text-muted">{t('Nur mit dem PC möglich')}</p>}
      <button onClick={start} disabled={blocked} className="w-full rounded-lg bg-brand px-3 py-1.5 font-semibold text-white shadow-glow hover:brightness-110 disabled:opacity-50">
        {t('Analyse starten')}
      </button>
      {method === 'watchlist' && shownFolderRuns.length > 0 && (
        <select value="" onChange={(e) => onShow(shownFolderRuns.find((a) => a.id === e.target.value)!)} className={FIELD} aria-label={t('Gespeicherte Analysen')}>
          <option value="" disabled>
            {t('Gespeicherte Analysen')}
          </option>
          {shownFolderRuns.map((a) => (
            <option key={a.id} value={a.id}>
              {dateTime(a.createdAt)} · {a.symbols.join(', ')}
              {a.replay && !replay && ` · ${t('Replay')}`}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}
