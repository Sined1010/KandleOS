import { Bell, Check, ChevronDown, Maximize, Minimize, MoreVertical, Pencil, SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import { armedCount } from '../shared/alarms'
import { t } from '../shared/i18n'
import { tfLabel } from '../shared/types'
import MarketBadge, { ExtIcon, extTitle } from '../renderer/src/components/MarketBadge'
import { formatChange, formatPrice } from '../renderer/src/lib/format'
import { usePcStatus } from '../renderer/src/lib/pcStatus'
import { standInText } from '../renderer/src/services/quoteFeed'
import { metaFor, useChartMeta } from '../renderer/src/store/chartMeta'
import { useQuotes, useStore } from '../renderer/src/store/useStore'
import { useUnseen } from '../renderer/src/components/EventsButton'
import { ON } from '../renderer/src/components/barLook'
import FiredBadge, { useFiredCount } from '../renderer/src/components/FiredBadge'
import { alarmLabel } from '../renderer/src/lib/alarmBadge'
import { indicatorsOn } from '../renderer/src/lib/setups'
import ActionMenu, { type ActionItem } from './ActionMenu'
import AskDialog, { type Ask } from './AskDialog'
import WatchStar, { removeFromWatchlist } from '../renderer/src/components/WatchStar'
import { notice } from './Notice'
import TabButton from './TabButton'
import Tap from './Tap'
import TimeframeGrid from './TimeframeGrid'
import { swallowClick } from './pressLogic'
import { useLongPress } from './useLongPress'

/** Below the tapped button: where a popup under it starts. */
const below = (button: HTMLElement) => button.getBoundingClientRect().bottom + 6
const cell = 'relative flex h-10 min-w-0 items-center justify-center gap-1 rounded-[10px] ring-1 ring-line active:text-white'
/** A cell's look: on (indicators on, alarms set) like the PC bar, else quiet. Never both, they would fight. */
const look = (on: boolean) => `${cell} ${on ? ON : 'bg-bg text-muted'}`

/**
 * The phone's header: tab button, name with star, market state and PC, price with currency, ⋮; below it six equal
 * buttons (candle size, drawing, indicators, alarms, full screen, and a cell the chart fills with its forecast button).
 */
export default function MobileHeader(p: { drawing: boolean; indicatorsOpen: boolean; onIndicators(): void; onDraw(): void; onMenu(): void; onPc(): void; onAlarm(): void; onFull(): void }) {
  const symbol = useStore((s) => s.symbol)
  const timeframe = useStore((s) => s.timeframe)
  const names = useStore((s) => s.names)
  const folders = useStore((s) => s.folders)
  const quote = useQuotes((s) => s.quotes[symbol])
  const { currency, timeZone } = metaFor(useChartMeta(), symbol)
  const pc = usePcStatus((s) => s.state)
  // Alpaca rejecting the key, Yahoo refusing every symbol, or offline (stocks.ts stockQuotes), as the PC's source badge.
  const source = useStore((s) => s.stockSource) ?? 'none'
  const stockError = useQuotes((s) => (source === 'none' ? null : s.stockError))
  const standIn = useQuotes((s) => (stockError ? null : s.standIn))
  const unseen = useUnseen(symbol).length
  const armed = useStore((s) => armedCount(s.alarms, s.symbol))
  const fired = useFiredCount()
  const indicatorCount = useStore((s) => indicatorsOn(s.indicators))
  const [grid, setGrid] = useState<number | null>(null)
  const [menu, setMenu] = useState<{ title: string; items: ActionItem[] } | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  const name = names[symbol] ?? symbol
  const inWatchlist = folders.some((f) => f.symbols.includes(symbol))

  const star = () => {
    if (inWatchlist) return void removeFromWatchlist(symbol)
    const s = useStore.getState()
    const add = (id: string, folder: string) => {
      s.addToFolder(id, symbol)
      notice(t('Zu „{name}“ hinzugefügt', { name: folder }))
    }
    setMenu({
      title: t('Zur Watchlist hinzufügen …'),
      items: [
        ...s.folders.map((f) => ({ label: f.name, onPick: () => add(f.id, f.name) })),
        {
          label: t('Neuer Ordner …'),
          onPick: () => setAsk({ title: t('Neuer Ordner'), ok: t('Anlegen'), onOk: (n) => add(s.addFolder(n), n) })
        }
      ]
    })
  }

  // Opens a menu or a question (as Tap's `opens`).
  const starTap = () => (swallowClick(document), star())
  const starPress = useLongPress(starTap, starTap)

  return (
    <>
      <div className="flex items-center gap-2 px-2 pt-1">
        <TabButton />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[15px] font-bold text-white">{name}</span>
            <WatchStar
              on={inWatchlist}
              press={starPress}
              title={inWatchlist ? t('Aus Watchlist löschen') : t('Zur Watchlist hinzufügen …')}
              small
            />
          </div>
          <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted">
            <MarketBadge symbol={symbol} timeZone={timeZone} plain />
            {/* Only while paired: green = PC reachable, grey = PC off (tap for details in the settings). */}
            {pc !== 'none' && (
              <Tap
                opens
                onTap={p.onPc}
                aria-label={pc === 'online' ? t('PC erreichbar') : t('PC aus')}
                className={`shrink-0 px-1 font-semibold ${pc === 'online' ? 'text-up' : 'text-muted'}`}
              >
                · PC
              </Tap>
            )}
            {stockError && (
              <Tap opens onTap={() => notice(stockError)} aria-label={t('Kursfehler: {error}', { error: stockError })} className="shrink-0 px-1 font-semibold text-down">
                · {t('Kursfehler')}
              </Tap>
            )}
            {standIn && (
              <Tap opens onTap={() => notice(standInText(standIn))} className="shrink-0 px-1 font-semibold text-yellow-400">
                · {t('Ersatz: Yahoo')}
              </Tap>
            )}
          </div>
        </div>
        {quote && (
          <div className="shrink-0 text-right tabular-nums">
            <div className="text-[15px] font-semibold text-white">
              {formatPrice(quote.price)}
              {currency && <span className="ml-1 text-[11px] font-semibold text-muted">{currency}</span>}
            </div>
            <div className={`text-xs font-medium ${quote.changePct >= 0 ? 'text-up' : 'text-down'}`}>{formatChange(quote.changePct)}</div>
            {/* Pre-market or after-hours price (US stocks), as the chart legend shows it on the PC. */}
            {quote.ext && (
              <div className="flex items-center justify-end gap-1 text-[11px]" title={extTitle(quote.ext)}>
                <ExtIcon phase={quote.ext.phase} size={11} />
                <span className="text-slate-200">{formatPrice(quote.ext.price)}</span>
                <span className={quote.ext.changePct >= 0 ? 'text-up' : 'text-down'}>{formatChange(quote.ext.changePct)}</span>
              </div>
            )}
          </div>
        )}
        {/* Events are in this menu; the yellow dot says there are unseen important events. */}
        <Tap opens onTap={p.onMenu} aria-label={unseen > 0 ? t('Mehr – neue Events') : t('Mehr')} className="mobile-icon relative w-8">
          <MoreVertical size={18} />
          {unseen > 0 && <span aria-hidden className="absolute right-0.5 top-1.5 h-2 w-2 rounded-full bg-amber-500" />}
        </Tap>
      </div>
      <div className="grid grid-cols-6 gap-2 px-2 pb-2 pt-1.5">
        <Tap opens onTap={(b) => setGrid(below(b))} aria-label={t('Alle Kerzengrößen')} aria-expanded={grid !== null} className="flex h-10 min-w-0 items-center justify-center gap-1 rounded-[10px] bg-brand text-sm font-semibold text-white shadow-glow active:brightness-110">
          {tfLabel(timeframe)}
          <ChevronDown size={16} className="text-white/80" />
        </Tap>
        <Tap
          opens
          onTap={p.onDraw}
          aria-label={p.drawing ? t('Zeichnen beenden') : t('Zeichnen')}
          aria-pressed={p.drawing}
          className={`${cell} ${p.drawing ? 'bg-brand text-white' : 'bg-bg text-muted'}`}
        >
          {p.drawing ? <Check size={18} /> : <Pencil size={18} />}
        </Tap>
        <Tap
          opens
          onTap={p.onIndicators}
          aria-label={indicatorCount ? `${t('Indikatoren')} (${indicatorCount})` : t('Indikatoren')}
          aria-expanded={p.indicatorsOpen}
          className={look(indicatorCount > 0)}
        >
          <SlidersHorizontal size={18} />
        </Tap>
        {/* On while alarms of this symbol wait (no number: it would read as fired); the badge counts firings not yet seen. */}
        <Tap opens onTap={p.onAlarm} aria-label={alarmLabel(armed, fired)} className={look(armed > 0)}>
          <Bell size={18} />
          <FiredBadge n={fired} />
        </Tap>
        <Tap opens onTap={p.onFull} aria-label={t('Vollbild')} className={look(false)}>
          <Maximize size={18} />
        </Tap>
        {/* ChartArea renders the forecast button in here (it owns the forecast's state). */}
        <div id="mobile-ki" className="h-10 min-w-0" />
      </div>
      {grid !== null && <TimeframeGrid top={grid} onClose={() => setGrid(null)} />}
      {menu && <ActionMenu title={menu.title} items={menu.items} onClose={() => setMenu(null)} />}
      {ask && <AskDialog ask={ask} onClose={() => setAsk(null)} />}
    </>
  )
}

/** In full screen only the candle size, drawing and the way out stay, small and see-through left of the price axis. */
export function FullscreenBar({ drawing, onDraw, onExit }: { drawing: boolean; onDraw(): void; onExit(): void }) {
  const timeframe = useStore((s) => s.timeframe)
  const [grid, setGrid] = useState<number | null>(null)
  const small = 'flex h-9 items-center justify-center gap-0.5 rounded-[10px] bg-panel/70 text-slate-200 ring-1 ring-line backdrop-blur'
  return (
    <>
      <div className="fixed z-30 flex gap-1.5" style={{ top: 'calc(max(env(safe-area-inset-top), var(--safe-area-inset-top, 0px)) + 8px)', right: 'calc(var(--axis-w, 56px) + 8px)' }}>
        <Tap opens onTap={(b) => setGrid(below(b))} aria-label={t('Alle Kerzengrößen')} className={`${small} px-2.5 text-sm font-semibold`}>
          {tfLabel(timeframe)}
          <ChevronDown size={15} className="text-muted" />
        </Tap>
        <Tap
          opens
          onTap={onDraw}
          aria-label={drawing ? t('Zeichnen beenden') : t('Zeichnen')}
          aria-pressed={drawing}
          className={`${small} w-9 ${drawing ? 'bg-brand text-white' : ''}`}
        >
          {drawing ? <Check size={17} /> : <Pencil size={17} />}
        </Tap>
        <Tap opens onTap={onExit} aria-label={t('Vollbild beenden')} className={`${small} w-9`}>
          <Minimize size={17} />
        </Tap>
      </div>
      {grid !== null && <TimeframeGrid top={grid} onClose={() => setGrid(null)} />}
    </>
  )
}
