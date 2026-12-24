import { BrainCircuit, Sparkles } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { kiButton } from '../renderer/src/lib/kiButton'
import { t } from '../shared/i18n'
import ActionMenu from './ActionMenu'
import { swallowClick } from './pressLogic'
import { useLongPress } from './useLongPress'

/**
 * The forecast button in the phone's header (ChartArea keeps the logic and renders this into the header).
 * Off: a tap starts the forecast; while no PC is paired the button is grey and a tap opens the settings, which offer the pairing. Shown: a tap offers "off" and the settings. Set to the analysis: a tap opens it.
 * A long press opens the settings always.
 */
export default function MobileKiButton(p: {
  ki: ReturnType<typeof kiButton>
  pct?: number
  pcOff: boolean
  onToggle(): void
  onAnalysis(): void
  onSettings(): void
  onNoPc(): void
  settings: ReactNode
}) {
  const [menu, setMenu] = useState(false)
  const { tap, shown, loading } = p.ki
  const analysis = tap === 'analysis'
  const press = useLongPress(p.onSettings, () => {
    if (analysis) p.onAnalysis()
    else if (tap === 'off') setMenu(true)
    else if (tap === 'menu') {
      // Android's click for this tap could land on the menu's backdrop and close it at once.
      swallowClick(document)
      p.onNoPc()
    } else if (tap === 'start') p.onToggle()
  })
  return (
    // Events from here bubble through the portal into the chart, where a pointerdown would deselect a drawing.
    <div className="relative h-full w-full" onPointerDown={(e) => e.stopPropagation()}>
      <button
        {...press}
        aria-label={tap === 'menu' ? t('KI-Funktion wählen') : analysis ? t('KI-Analyse') : shown ? t('Prognose aus') : t('KI-Prognose')}
        aria-disabled={tap === null}
        className={`flex h-full w-full items-center justify-center gap-1 rounded-[10px] text-sm font-semibold text-white ${
          shown ? 'bg-brand shadow-glow ring-2 ring-white/70' : 'bg-brand'
        } ${
          // Its menu is open: an outline set apart from the button (not the white ring, which means "forecast shown"; not a
          // shadow, which shadow-glow would override); it still shows on a greyed-out button.
          p.settings ? 'outline outline-2 outline-offset-2 outline-indigo-300' : ''
        } ${loading ? 'animate-pulse' : ''} ${tap === null && !loading ? 'opacity-40' : ''} ${(p.pcOff && !shown && !analysis) || tap === 'menu' ? 'opacity-40 grayscale' : ''}`}
      >
        {analysis ? <BrainCircuit size={16} /> : <Sparkles size={16} className="text-amber-200" />}
        {loading ? (p.pct !== undefined && p.pct < 100 ? `${p.pct} %` : '…') : t('KI')}
      </button>
      {p.settings}
      {menu && (
        <ActionMenu
          title={t('KI-Prognose')}
          onClose={() => setMenu(false)}
          items={[
            { label: t('Prognose aus'), onPick: p.onToggle },
            { label: t('Anzeige und Analyse …'), onPick: p.onSettings }
          ]}
        />
      )}
    </div>
  )
}
