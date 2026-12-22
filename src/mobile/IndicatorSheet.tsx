import { Haptics, ImpactStyle } from '@capacitor/haptics'
import { ChevronDown, Info, Minus, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState, type ComponentProps, type ReactNode, type TouchEvent } from 'react'
import { t } from '../shared/i18n'
import { PATTERN_NAME } from '../shared/patterns'
import { NumberField, PATTERNS_INFO, ROWS } from '../renderer/src/components/TopBar'
import { decimal } from '../renderer/src/lib/format'
import { indicatorsOn, SETUPS, setupOn, setupPatch, setupsOf } from '../renderer/src/lib/setups'
import { useEventsUi } from '../renderer/src/store/eventsUi'
import { usePatternsUi } from '../renderer/src/store/patternsUi'
import { useStore } from '../renderer/src/store/useStore'
import Sheet from './Sheet'
import { stepValue } from './stepValue'
import { useLongPress } from './useLongPress'

/** No click after the tap: it would hit what has moved or come to light under the finger by then. */
const noClick = (e: TouchEvent) => {
  if (e.cancelable) e.preventDefault()
}

type Name = keyof typeof ROWS
const NAMES = Object.keys(ROWS) as Name[]

/** Acts on lifting the finger: Android drops the first click after a swipe (pressLogic.ts). Holding acts like a tap. */
function Tap({ onTap, disabled, ...rest }: { onTap(): void } & ComponentProps<'button'>) {
  const act = disabled ? () => {} : onTap
  return <button {...rest} {...useLongPress(act, act)} disabled={disabled} />
}

const Switch = ({ on, label, onTap }: { on: boolean; label: string; onTap(): void }) => (
  <Tap role="switch" aria-checked={on} aria-label={label} onTap={onTap} className="flex h-12 w-14 shrink-0 items-center justify-center rounded-lg">
    <span className={`relative h-6 w-10 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-line'}`}>
      <span className={`absolute top-[3px] h-[18px] w-[18px] rounded-full transition-[left] ${on ? 'left-[19px] bg-white' : 'left-[3px] bg-muted'}`} />
    </span>
  </Tap>
)

const Head = ({ children }: { children: ReactNode }) => <h3 className="px-4 pt-2 text-[11px] uppercase tracking-wider text-muted">{children}</h3>

/** What unfolds below a row; scrolls itself into sight. */
function Fold({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  // In braces: newer Chromium returns a promise here, which React would take for the clean-up.
  useEffect(() => {
    void ref.current!.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [])
  return (
    <div ref={ref} className="mx-3 mb-1.5 rounded-xl bg-bg px-3 py-1">
      {children}
    </div>
  )
}

/** A row that only switches (setup, candlestick patterns), with its explanation behind the (i). */
function InfoRow(p: { label: string; on: boolean; onSwitch(): void; info: string; open: boolean; onInfo(): void; children?: ReactNode }) {
  return (
    <>
      <div className="flex min-h-12 items-center pl-4 pr-1">
        {/* The switch says the same to TalkBack. */}
        <Tap aria-hidden tabIndex={-1} onTap={p.onSwitch} className="min-h-12 min-w-0 flex-1 text-left text-[15px] text-white">
          {p.label}
        </Tap>
        <Tap aria-label={`${t('Was bedeutet das?')} ${p.label}`} aria-expanded={p.open} onTap={p.onInfo} className={`flex h-12 w-11 shrink-0 items-center justify-center rounded-lg ${p.open ? 'text-white' : 'text-muted'}`}>
          <Info size={18} />
        </Tap>
        <Switch on={p.on} label={p.label} onTap={p.onSwitch} />
      </div>
      {p.children}
      {p.open && (
        <Fold>
          <p className="py-1 text-sm leading-relaxed text-slate-300">
            {p.info} <span className="text-muted">{t('Keine Anlageberatung')}.</span>
          </p>
        </Fold>
      )}
    </>
  )
}

/** The phone's indicator menu: a list from below, half open so the candles stay in sight while values change. */
export default function IndicatorSheet({ onClose }: { onClose(): void }) {
  const indicators = useStore((s) => s.indicators)
  const setIndicator = useStore((s) => s.setIndicator)
  const setIndicators = useStore((s) => s.setIndicators)
  const patterns = usePatternsUi((s) => s.current)
  const [pos, setPos] = useState<'half' | 'full'>('half')
  /** The one row unfolded: an indicator's values, or the explanation of a setup or the patterns. */
  const [open, setOpen] = useState<string | null>(null)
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
        <div className="flex min-h-12 items-center pl-4 pr-1">
          <Tap
            {...(params.length ? { 'aria-expanded': isOpen } : { 'aria-hidden': true, tabIndex: -1 })}
            onTap={params.length ? () => toggle(name) : flip}
            // Folding another row moves these up: the click would land in a number field. A plain name needs it to end typing.
            onTouchEnd={params.length ? noClick : undefined}
            className="flex min-h-12 min-w-0 flex-1 flex-wrap content-center items-baseline gap-x-2 text-left"
          >
            <span className="text-[15px] text-white">{t(label)}</span>
            {setupsOf(name)
              .filter((s) => setupOn(indicators, s))
              .map((s) => (
                <span key={s.id} className="whitespace-nowrap text-xs text-muted">
                  · {t(s.short)}
                </span>
              ))}
            {params.length > 0 && (
              <span className="flex items-center gap-1 whitespace-nowrap text-[13px] text-muted">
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

  return (
    <Sheet
      panel
      className="sheet-up"
      pos={pos}
      onPos={(p) => (p === 'low' ? onClose() : setPos(p))}
      head={
        <div className="flex items-center gap-2 pl-4 pr-1">
          <h2 className="text-[15px] font-semibold text-white">{t('Indikatoren')}</h2>
          <span className="flex-1 text-[13px] text-muted">{t('{n} an', { n: indicatorsOn(indicators) })}</span>
          {/* Closing a moment later: gone at once, the button could not stop the click, and it would hit the header's ⋮ below. */}
          <Tap aria-label={t('Schließen')} onTap={() => setTimeout(onClose)} onTouchEnd={noClick} className="flex h-11 w-14 items-center justify-center rounded-lg text-muted">
            <X size={18} />
          </Tap>
        </div>
      }
    >
      <div role="dialog" aria-label={t('Indikatoren')} className="pb-3">
        <Head>{t('Setups')}</Head>
        {SETUPS.map((s) => (
          <InfoRow key={s.id} label={t(s.label)} on={setupOn(indicators, s)} onSwitch={() => setIndicators(setupPatch(indicators, s, !setupOn(indicators, s)))} info={t(s.info)} open={open === s.id} onInfo={() => toggle(s.id)} />
        ))}
        <Head>{t('Im Chart')}</Head>
        {NAMES.filter((n) => !ROWS[n].below).map(row)}
        <Head>{t('Unter dem Chart')}</Head>
        {NAMES.filter((n) => ROWS[n].below).map(row)}
        <Head>{t('Kerzenmuster')}</Head>
        <InfoRow label={t('Kerzenmuster anzeigen')} on={indicators.patterns.on} onSwitch={() => setIndicator('patterns', { on: !indicators.patterns.on })} info={t(PATTERNS_INFO)} open={open === 'patterns'} onInfo={() => toggle('patterns')}>
          {indicators.patterns.on && (
            <p className="-mt-1.5 px-4 pb-1.5 text-[13px] text-muted">
              {patterns.length ? t('derzeit: {names}', { names: patterns.map((id) => PATTERN_NAME[id]).join(' · ') }) : t('derzeit kein Muster')}
            </p>
          )}
        </InfoRow>
      </div>
    </Sheet>
  )
}
