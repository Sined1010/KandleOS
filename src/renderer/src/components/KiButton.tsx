import { BrainCircuit, Check, ChevronDown, Sparkles, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '../../../shared/i18n'
import type { AiMode, kiButton } from '../lib/kiButton'

/** Rest on the button before the switcher opens; away from both that long closes it. */
const OPEN_MS = 250
const CLOSE_MS = 250
/** After a pick the switcher stays until the new label has rolled in. */
const PICKED_MS = 450
/** The two labels: stacked in one grid cell, the chosen one rolls in from below or above. */
const ROLL = 'col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition duration-[420ms] ease-[cubic-bezier(.34,1.45,.64,1)] motion-reduce:transition-none'

/** The PC's KI button: the action, the arrow for its menu, and a small switcher (forecast or analysis) under it while the mouse rests on it. */
export default function KiButton({ ki, mode, forecastLabel, detail, note, menuOpen, menu, onTap, onMenu, onMode }: {
  ki: ReturnType<typeof kiButton>
  mode: AiMode
  forecastLabel: string
  detail: string
  /** Shown in the switcher: why nothing can start, or what the first start loads. */
  note?: string
  menuOpen: boolean
  menu: ReactNode
  onTap(): void
  onMenu(): void
  onMode(mode: AiMode): void
}) {
  const [open, setOpen] = useState(false)
  const timer = useRef<number>(undefined)
  const menuClosed = useRef(-Infinity)
  const after = (ms: number, next: boolean) => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(next), ms)
  }
  const shut = () => {
    clearTimeout(timer.current)
    setOpen(false)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (!menuOpen) return
    shut()
    return () => {
      menuClosed.current = performance.now()
    }
  }, [menuOpen])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Closes only the switcher: not also the full screen, a drawing or the replay (ChartArea looks for data-ki-switch).
      e.stopImmediatePropagation()
      shut()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  const option = (id: AiMode, icon: ReactNode, name: string, text: string) => (
    <button
      // Keeps the focus where it was: this button is gone a moment later.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        onMode(id)
        after(PICKED_MS, false)
      }}
      aria-pressed={mode === id}
      className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left ${mode === id ? 'bg-accent/14 text-accent-soft' : 'text-white hover:bg-line'}`}
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold">{name}</span>
        <span className="block text-[11px] text-muted">{text}</span>
      </span>
      {mode === id && <Check size={14} aria-hidden />}
    </button>
  )
  const lit = open || menuOpen
  return (
    <div className="snap-hide relative flex">
      {/* Without the menu, whose backdrop covers the window: the mouse on that is not on the button. */}
      <div
        className="group relative"
        onPointerEnter={(e) => {
          // Mouse and touchpad only, not while dragging. The menu just closed by a click here: the mouse did not come for the switcher.
          if (e.pointerType !== 'mouse' || e.buttons || menuOpen || performance.now() - menuClosed.current < 300) return
          after(OPEN_MS, true)
        }}
        onPointerLeave={() => after(CLOSE_MS, false)}
      >
        <div className={`flex rounded-lg ${ki.shown ? 'bg-panel/90 text-slate-200 ring-1 ring-accent/60 backdrop-blur' : 'bg-brand text-white shadow-glow'}`}>
          <button
            onClick={() => {
              shut()
              onTap()
            }}
            aria-label={mode === 'analysis' ? t('KI-Analyse') : forecastLabel}
            disabled={ki.tap === null}
            aria-description={detail}
            // Both labels share one grid cell: the button keeps its width while they roll past each other.
            className={`grid overflow-hidden rounded-l-lg px-3 py-1.5 text-sm font-semibold ${ki.loading ? 'animate-pulse disabled:cursor-wait disabled:opacity-90' : 'disabled:cursor-not-allowed disabled:opacity-40'}`}
          >
            <span aria-hidden={mode !== 'forecast'} className={`${ROLL} ${mode === 'forecast' ? '' : '-translate-y-[180%] opacity-0'}`}>
              {ki.shown ? <X size={15} /> : <Sparkles size={15} className="text-amber-200" />}
              {forecastLabel}
            </span>
            <span aria-hidden={mode !== 'analysis'} className={`${ROLL} ${mode === 'analysis' ? '' : 'translate-y-[180%] opacity-0'}`}>
              <BrainCircuit size={15} />
              {t('KI-Analyse')}
            </span>
          </button>
          <button
            onClick={() => {
              shut()
              onMenu()
            }}
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            aria-description={t('KI-Prognose oder KI-Analyse für diesen Knopf, dazu die Einstellungen der Prognose')}
            aria-label={t('KI-Funktion wählen')}
            className={`ki-line ${mode === 'analysis' ? 'ki-line-low' : ''} relative rounded-lg px-[13px] transition-colors ${
              ki.shown ? `group-hover:bg-line ${lit ? 'bg-line' : ''}` : `group-hover:bg-white/26 ${lit ? 'bg-white/26' : ''}`
            }`}
          >
            <ChevronDown size={20} strokeWidth={2.6} className={`transition-transform motion-reduce:transition-none ${lit ? 'rotate-180' : ''}`} />
          </button>
        </div>
        {open && (
          // The gap belongs to it, so the mouse gets across.
          <div className="absolute right-0 top-full z-30 w-[248px] pt-2">
            <div role="group" data-ki-switch aria-label={t('KI-Funktion wählen')} className="rounded-xl border border-line bg-panel p-1 shadow-2xl shadow-black/50">
              {option('forecast', <Sparkles size={15} className="shrink-0 text-amber-200" />, t('KI-Prognose'), t('Wohin der Kurs laufen könnte'))}
              {option('analysis', <BrainCircuit size={15} className="shrink-0" />, t('KI-Analyse'), t('Was die Daten zum Wert zeigen'))}
              {note && <p className="mt-1 border-t border-line px-2.5 py-1.5 text-[11px] leading-snug text-muted">{note}</p>}
            </div>
          </div>
        )}
      </div>
      {menu}
    </div>
  )
}
