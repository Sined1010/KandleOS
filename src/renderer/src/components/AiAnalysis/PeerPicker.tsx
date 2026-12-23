import { useEffect, useMemo, useState } from 'react'
import type { Gap } from '../../../../shared/analysis/asof'
import { secEligible } from '../../../../shared/analysis/coverage'
import { addPeer, checkPreview, listBlocked, removePeer, type PeerList, type PeerPreview } from '../../../../shared/analysis/peerList'
import { sizeOf } from '../../../../shared/analysis/peers'
import { isGap } from '../../../../shared/analysis/asof'
import { t } from '../../../../shared/i18n'
import { PEERS } from '../../../../shared/analysis/peers'
import { fixed } from '../../lib/format'
import { IS_MOBILE } from '../../lib/platform'
import { useAiRoute } from '../../../../mobile/aiRoute'
import { useStore } from '../../store/useStore'

const FIELD = `w-full rounded-md bg-bg px-1.5 py-1 text-slate-200 outline-none ring-1 ring-line${IS_MOBILE ? ' min-h-11' : ''}`
const BTN = `shrink-0 rounded-md px-2 py-1.5 text-muted ring-1 ring-line hover:bg-line hover:text-white disabled:opacity-50${IS_MOBILE ? ' min-h-11 min-w-11' : ''}`

/** The firms the run would compare, before it starts; the user may remove or add some. Nothing is stored. */
export default function PeerPicker({ symbol, asOf, asOfDay, disabled, list, onList }: { symbol: string; asOf?: number; asOfDay?: number; disabled: boolean; list: PeerList | null; onList(l: PeerList | null): void }) {
  const route = useAiRoute((s) => s.route)
  const folders = useStore((s) => s.folders)
  const [found, setFound] = useState<PeerPreview | Gap | null>(null)
  const [input, setInput] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    setFound(null)
    setError('')
    onList(null)
    const done = (r: unknown) => {
      // An answer for another value or day is thrown away.
      if (!live) return
      const c = checkPreview(r)
      setFound(c)
      onList({ symbol, auto: isGap(c) ? [] : c.peers.map((p) => p.symbol), list: isGap(c) ? [] : c.peers.map((p) => p.symbol) })
    }
    // Switching quickly through values must not queue a search for each.
    const wait = setTimeout(() => void window.api.analysis.peers(symbol, asOf).then(done, () => done(null)), 400)
    return () => {
      live = false
      clearTimeout(wait)
    }
  }, [symbol, asOfDay, route]) // eslint-disable-line react-hooks/exhaustive-deps -- asOf counts per day (asOfDay); onList is a new function each render

  const mine = list?.symbol === symbol ? list : null
  const info = new Map(found && !isGap(found) ? found.peers.map((p) => [p.symbol, p]) : [])
  const fromWatchlist = useMemo(
    () => [...new Set(folders.flatMap((f) => f.symbols))].filter((s) => s !== symbol && secEligible(s) && !mine?.list.includes(s)),
    [folders, symbol, mine]
  )
  const add = (s: string) => {
    if (!mine) return
    const r = addPeer(mine, s)
    if ('error' in r) return setError(r.error)
    setError('')
    setInput('')
    onList(r)
  }
  const changed = !!mine && (mine.list.length !== mine.auto.length || mine.list.some((s) => !mine.auto.includes(s)))

  return (
    <div className="space-y-1.5 rounded-lg bg-bg p-2 ring-1 ring-line">
      {!found && <p className="text-muted">{t('Vergleichsfirmen werden gesucht …')}</p>}
      {found && isGap(found) && <p className="text-muted">{found.reason}</p>}
      {mine?.list.map((s) => {
        const p = info.get(s)
        return (
          <div key={s} className="flex items-center gap-2">
            <p className="min-w-0 flex-1 leading-snug">
              <span className="break-words text-slate-200">{p?.name ?? s}</span> <span className="text-muted">{p ? `${s} · ` : ''}{sizeOf(p?.ratio ?? null)}</span>
            </p>
            <button onClick={() => onList(removePeer(mine, s))} disabled={disabled} aria-label={t('{name} entfernen', { name: p?.name ?? s })} className={BTN}>
              {t('Entfernen')}
            </button>
          </div>
        )
      })}
      {mine && (
        <>
          <div className="flex gap-1">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && add(input)}
              disabled={disabled}
              placeholder={t('Symbol ergänzen')}
              aria-label={t('Symbol ergänzen')}
              className={FIELD}
            />
            <button onClick={() => add(input)} disabled={disabled || !input.trim()} className={BTN}>
              {t('Ergänzen')}
            </button>
          </div>
          {fromWatchlist.length > 0 && (
            <select value="" onChange={(e) => add(e.target.value)} disabled={disabled} className={FIELD} aria-label={t('Aus der Watchlist')}>
              <option value="" disabled>
                {t('Aus der Watchlist')}
              </option>
              {fromWatchlist.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          )}
          {listBlocked(mine, symbol) && <p className="text-muted">{mine.list.length < PEERS.min ? t('Mindestens {n} Firmen nötig', { n: fixed(PEERS.min, 0) }) : t('Höchstens {n} Firmen', { n: fixed(PEERS.max, 0) })}</p>}
          {error && <p className="text-down-soft">{error}</p>}
          {changed && (
            <button onClick={() => onList({ ...mine, list: [...mine.auto] })} disabled={disabled} className={BTN}>
              {t('Automatische Liste')}
            </button>
          )}
          <p className="text-[11px] leading-snug text-muted">{t('Firmen ohne passende Zahlen oder Kurse fallen beim Rechnen weg.')}</p>
        </>
      )}
    </div>
  )
}
