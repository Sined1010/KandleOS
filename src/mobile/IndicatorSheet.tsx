import { Haptics, ImpactStyle } from '@capacitor/haptics'
import { ChevronDown, Info, Minus, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode, type TouchEvent } from 'react'
import { msg, t } from '../shared/i18n'
import { PATTERN_NAME } from '../shared/patterns'
import { NumberField, PATTERNS_INFO, ROWS } from '../renderer/src/components/TopBar'
import { decimal } from '../renderer/src/lib/format'
import { INDICATOR_COLOR } from '../renderer/src/lib/indicatorColors'
import { indicatorsOn, SETUPS, setupOn, setupPatch, setupsOf } from '../renderer/src/lib/setups'
import { useEventsUi } from '../renderer/src/store/eventsUi'
import { usePatternsUi } from '../renderer/src/store/patternsUi'
import { useStore } from '../renderer/src/store/useStore'
import { rowsOf, type IndicatorName, type IndicatorTab } from './indicatorTabs'
import Sheet from './Sheet'
import { stepValue } from './stepValue'
import Tap from './Tap'
import { useChartTap } from './useChartTap'

/** No click after the tap: it would hit what has moved or come to light under the finger by then. */
const noClick = (e: TouchEvent) => {
  if (e.cancelable) e.preventDefault()
}

type Name = keyof typeof ROWS
const NAMES = Object.keys(ROWS) as Name[]
const TABS: [IndicatorTab, string][] = [
  ['all', msg('Alle')],
  ['on', msg('An · {n}')],
  ['chart', msg('Im Chart')],
  ['below', msg('Darunter')],
  ['patterns', msg('Muster')]
]
/** What each indicator shows, in a few words. */
const HINT: Record<Name, string> = {
  sma: msg('Durchschnitt der letzten {n} Kerzen'),
  ema: msg('Durchschnitt, neue Kerzen zählen mehr'),
  ema3: msg('Drei EMAs: kurz, mittel und lang'),
  bb: msg('Übliche Schwankung um den Durchschnitt'),
  squeeze: msg('Ungewöhnlich ruhige Phasen'),
  vwap: msg('Tagesdurchschnitt, nach Volumen gewichtet'),
  vp: msg('Volumen je Kurshöhe'),
  supertrend: msg('Trendrichtung aus Kurs und Schwankung'),
  rsi: msg('Überkauft oder überverkauft, 0 bis 100'),
  macd: msg('Abstand zweier Durchschnitte'),
  stoch: msg('Lage in der letzten Kursspanne, 0 bis 100'),
  atr: msg('Typische Schwankung je Kerze'),
  adx: msg('Stärke des Trends, ohne Richtung')
}

const Switch = ({ on, label, onTap }: { on: boolean; label: string; onTap(): void }) => (
  <Tap role="switch" aria-checked={on} aria-label={label} onTap={onTap} className="flex h-12 w-14 shrink-0 items-center justify-center rounded-lg">
    <span className={`relative h-6 w-10 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-line'}`}>
      <span className={`absolute top-[3px] h-[18px] w-[18px] rounded-full transition-[left] ${on ? 'left-[19px] bg-white' : 'left-[3px] bg-muted'}`} />
    </span>
  </Tap>
)

/** Rows that belong together, on one card. */
const Card = ({ children }: { children: ReactNode }) => <div className="mx-2.5 divide-y divide-line overflow-hidden rounded-2xl bg-bg">{children}</div>

const Head = ({ children }: { children: ReactNode }) => <h3 className="px-4 pb-1 pt-3 text-[11px] uppercase tracking-wider text-muted">{children}</h3>

/** What unfolds below a row; scrolls itself into sight, unless it is there from the start (`still`). */
function Fold({ still, children }: { still?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  // In braces: newer Chromium returns a promise here, which React would take for the clean-up.
  useEffect(() => {
    if (!still) void ref.current!.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [])
  return (
    <div ref={ref} className="mx-2 mb-2 rounded-xl bg-panel px-3 py-1">
      {children}
    </div>
  )
}

/** A row that only switches (setup, candlestick patterns), with its explanation behind the (i); without `onInfo` it always shows. */
function InfoRow(p: { label: string; hint: string; on: boolean; onSwitch(): void; info: string; open: boolean; onInfo?(): void; children?: ReactNode }) {
  return (
    <div>
      <div className="flex min-h-14 items-center pl-3 pr-0.5">
        {/* The switch says the same to TalkBack. */}
        <Tap aria-hidden tabIndex={-1} onTap={p.onSwitch} className="min-h-14 min-w-0 flex-1 text-left">
          <span className="block text-[15px] text-white">{p.label}</span>
          <span className="block text-xs text-muted">{p.hint}</span>
        </Tap>
        {p.onInfo && <Tap aria-label={`${t('Was bedeutet das?')} ${p.label}`} aria-expanded={p.open} onTap={p.onInfo} className={`flex h-12 w-11 shrink-0 items-center justify-center rounded-lg ${p.open ? 'text-white' : 'text-muted'}`}>
          <Info size={18} />
        </Tap>}
        <Switch on={p.on} label={p.label} onTap={p.onSwitch} />
      </div>
      {p.children}
      {p.open && (
        <Fold still={!p.onInfo}>
          <p className="py-1 text-sm leading-relaxed text-slate-300">
            {p.info} <span className="text-muted">{t('Keine Anlageberatung')}.</span>
          </p>
        </Fold>
      )}
    </div>
  )
}

/**
 * The phone's indicator menu: a list from below, half open so the candles stay in sight while values change. A tap on the
 * chart closes it; moving or zooming the chart does not.
 */
export default function IndicatorSheet({ onClose }: { onClose(): void }) {
  const indicators = useStore((s) => s.indicators)
  const setIndicator = useStore((s) => s.setIndicator)
  const setIndicators = useStore((s) => s.setIndicators)
  const patterns = usePatternsUi((s) => s.current)
  const [pos, setPos] = useState<'half' | 'full'>('half')
  /** The one row unfolded: an indicator's values, or the explanation of a setup or the patterns. */
  const [open, setOpen] = useState<string | null>(null)
  const [tab, setTab] = useState<IndicatorTab>('all')
  /** What was on when the tab was opened. */
  const [kept, setKept] = useState<ReadonlySet<IndicatorName>>(new Set())
  const all: IndicatorName[] = [...NAMES, 'patterns']
  const isOn = (n: IndicatorName) => indicators[n].on
  const shown = rowsOf(tab, all, (n) => n !== 'patterns' && !!ROWS[n].below, isOn, kept)
  const pick = (id: IndicatorTab) => {
    setKept(new Set(all.filter(isOn)))
    setOpen(null)
    setTab(id)
  }
  useChartTap(onClose)
  const toggle = (id: string) => setOpen((o) => (o === id ? null : id))
  useEffect(() => void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {}), [])
  // A tap on a pattern, an event or a drawing opens its card or bar at the bottom of the chart, behind this sheet.
  useEffect(() => {
    const off = [
      usePatternsUi.subscribe((s, old) => s.open && s.open !== old.open && onClose()),
      useEventsUi.subscribe((s, old) => s.selected && s.selected !== old.selected && onClose()),
      useStore.subscribe((s, old) => s.selectedId && s.selectedId !== old.selectedId && onClose())
    ]
    return () => off.forEach((f) => f())
  }, [])

  const row = (name: Name) => {
    const { label, params } = ROWS[name]
    const cfg = indicators[name] as unknown as Record<string, number | boolean>
    const flip = () => setIndicator(name, { on: !cfg.on })
    const isOpen = open === name
    return (
      <div key={name}>
        <div className="flex min-h-14 items-center pl-3 pr-0.5">
          <Tap
            {...(params.length ? { 'aria-expanded': isOpen } : { 'aria-hidden': true, tabIndex: -1 })}
            onTap={params.length ? () => toggle(name) : flip}
            // Folding another row moves these up: the click would land in a number field. A plain name needs it to end typing.
            onTouchEnd={params.length ? noClick : undefined}
            className="flex min-h-14 min-w-0 flex-1 items-center gap-2.5 text-left"
          >
            {/* The colour of its line on the chart. */}
            {cfg.on && <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: INDICATOR_COLOR[name] }} />}
            <span className="min-w-0 flex-1 py-1.5">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-[15px] text-white">{t(label)}</span>
                {setupsOf(name)
                  .filter((s) => setupOn(indicators, s))
                  .map((s) => (
                    <span key={s.id} className="whitespace-nowrap text-xs text-muted">
                      · {t(s.short)}
                    </span>
                  ))}
              </span>
              <span className="block text-xs text-muted">{t(HINT[name], { n: cfg.period as number })}</span>
            </span>
            {params.length > 0 && (
              <span className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[13px] text-slate-300 ring-1 ring-line">
                {params.map(([field]) => decimal(String(cfg[field]))).join(' · ')}
                <ChevronDown size={14} aria-hidden className={isOpen ? 'rotate-180' : ''} />
              </span>
            )}
          </Tap>
          <Switch on={cfg.on as boolean} label={t(label)} onTap={flip} />
        </div>
        {isOpen && (
          <Fold>
            {params.map(([field, text, step = 1]) => {
              const value = cfg[field] as number
              const full = `${t(label)} ${t(text)}`
              const button = (dir: 1 | -1) => (
                <Tap
                  aria-label={dir < 0 ? t('{name} verringern', { name: full }) : t('{name} erhöhen', { name: full })}
                  disabled={stepValue(value, dir, step) === value}
                  onTap={() => setIndicator(name, { [field]: stepValue(value, dir, step) })}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-line text-white disabled:opacity-30"
                >
                  {dir < 0 ? <Minus size={18} /> : <Plus size={18} />}
                </Tap>
              )
              return (
                <div key={field} className="flex min-h-12 items-center gap-1.5">
                  <span className="min-w-0 flex-1 text-sm text-slate-300">{t(text)}</span>
                  {button(-1)}
                  <NumberField
                    label={full}
                    title={t(text)}
                    min={step}
                    max={500}
                    step={step}
                    value={value}
                    onValue={(v) => setIndicator(name, { [field]: v })}
                    // Beside the keyboard half a sheet would show hardly a row.
                    onFocus={() => setPos('full')}
                    className="h-11 w-16 rounded-lg bg-transparent text-center text-[15px] text-white outline-none focus:ring-1 focus:ring-accent"
                  />
                  {button(1)}
                </div>
              )
            })}
          </Fold>
        )}
      </div>
    )
  }

  const patternRow = (
    <InfoRow
      key="patterns"
      label={t('Kerzenmuster anzeigen')}
      hint={t('Bekannte Formen an den letzten 3 fertigen Kerzen')}
      on={indicators.patterns.on}
      onSwitch={() => setIndicator('patterns', { on: !indicators.patterns.on })}
      info={t(PATTERNS_INFO)}
      open={tab === 'patterns' || open === 'patterns'}
      onInfo={tab === 'patterns' ? undefined : () => toggle('patterns')}
    >
      {indicators.patterns.on && (
        <p className="px-3 pb-2 text-[13px] text-slate-300">
          {patterns.length ? t('derzeit: {names}', { names: patterns.map((id) => PATTERN_NAME[id]).join(' · ') }) : t('derzeit kein Muster')}
        </p>
      )}
    </InfoRow>
  )
  const rows = (names: IndicatorName[]) => <Card>{names.map((n) => (n === 'patterns' ? patternRow : row(n)))}</Card>

  return (
    <Sheet
      panel
      page={tab}
      className="sheet-up"
      pos={pos}
      onPos={(p) => (p === 'low' ? onClose() : setPos(p))}
      head={
        <>
          <div className="flex items-center gap-2 pl-4 pr-1">
            <h2 className="flex-1 text-[15px] font-semibold text-white">{t('Indikatoren')}</h2>
            {/* Closing a moment later: gone at once, the button could not stop the click, and it would hit the header's ⋮ below. */}
            <Tap aria-label={t('Schließen')} onTap={() => setTimeout(onClose)} onTouchEnd={noClick} className="flex h-11 w-14 items-center justify-center rounded-lg text-muted">
              <X size={18} />
            </Tap>
          </div>
          {/* Large text or a long language: the row scrolls sideways instead of cutting names. */}
          <div role="tablist" aria-label={t('Indikatoren')} className="mx-2.5 mb-2 flex touch-pan-x overflow-x-auto rounded-xl bg-bg p-0.5">
            {TABS.map(([id, label]) => (
              <Tap
                key={id}
                role="tab"
                aria-selected={tab === id}
                onTap={() => pick(id)}
                className={`h-12 flex-auto shrink-0 whitespace-nowrap rounded-[10px] px-2 text-[13px] ${tab === id ? 'bg-accent/14 font-semibold text-accent-soft' : 'text-muted'}`}
              >
                {t(label, { n: indicatorsOn(indicators) })}
              </Tap>
            ))}
          </div>
        </>
      }
    >
      <div role="dialog" aria-label={t('Indikatoren')} className="pb-3">
        {tab === 'all' ? (
          <>
            <Head>{t('Setups')}</Head>
            <Card>
              {SETUPS.map((s) => (
                <InfoRow
                  key={s.id}
                  label={t(s.label)}
                  hint={t('Schaltet {n} Indikatoren zusammen', { n: s.members.length })}
                  on={setupOn(indicators, s)}
                  onSwitch={() => setIndicators(setupPatch(indicators, s, !setupOn(indicators, s)))}
                  info={t(s.info)}
                  open={open === s.id}
                  onInfo={() => toggle(s.id)}
                />
              ))}
            </Card>
            <Head>{t('Im Chart')}</Head>
            {rows(NAMES.filter((n) => !ROWS[n].below))}
            <Head>{t('Unter dem Chart')}</Head>
            {rows(NAMES.filter((n) => ROWS[n].below))}
            <Head>{t('Kerzenmuster')}</Head>
            {rows(['patterns'])}
          </>
        ) : shown.length ? (
          rows(shown)
        ) : (
          <p className="px-4 py-6 text-center text-sm text-muted">{t('Gerade ist kein Indikator eingeschaltet.')}</p>
        )}
      </div>
    </Sheet>
  )
}
