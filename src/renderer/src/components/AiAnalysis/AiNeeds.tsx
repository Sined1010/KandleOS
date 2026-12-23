import { PC_OLD } from '../../../../mobile/aiRoute'
import { msg, t } from '../../../../shared/i18n'
import type { AiState } from '../../lib/aiLage'
import { IS_MOBILE } from '../../lib/platform'

const PC_AWAY = msg('PC nicht erreichbar – ist er an und im selben WLAN oder VPN?')
const WHY = { off: PC_AWAY, old: PC_OLD, failed: msg('Dein PC hat nicht richtig geantwortet.') }

/** What stands between the user and an analysis; empty when nothing does. */
export function lageText({ lage, provider, why }: AiState): string {
  switch (lage) {
    case 'pcOff':
      return t(PC_AWAY)
    case 'pcOld':
      return t(PC_OLD)
    case 'checking':
      return t('Prüfe …')
    case 'noKey':
      return t('Für {provider} ist noch kein API-Key hinterlegt.', { provider: t(provider.label) })
    case 'ownNoKey':
      return why ? t(WHY[why]) : t('Die Analyse rechnet auf diesem Handy mit einer Cloud-KI. Dafür brauchst du einen eigenen API-Key.')
    default:
      return ''
  }
}

/** Why a paired phone runs it itself, and that it does; empty when there is no reason to give (the place is then said on its own). */
export function ownWayNote({ why }: AiState): string {
  return !why ? '' : why === 'off' ? t('PC nicht erreichbar. Rechnet auf diesem Handy.') : `${t(WHY[why])} ${t('Rechnet auf diesem Handy')}.`
}

export const aiButton = (quiet = false): string =>
  `mt-2 w-full rounded-lg px-3 ${IS_MOBILE ? 'min-h-11' : 'py-1.5'} ${
    quiet ? 'text-slate-300 ring-1 ring-line hover:text-white' : 'bg-brand font-semibold text-white shadow-glow hover:brightness-110'
  }`

/** The same, with the way out of it: set up the phone's own AI (or pair a phone that never was), or the PC's provider (there only). */
export default function AiNeeds({ ai, onSetup, onClose }: { ai: AiState; onSetup(): void; onClose(): void }) {
  const { lage, pc } = ai
  return (
    <>
      <p role="status" className={lage === 'checking' ? 'text-muted' : 'text-slate-200'}>{lageText(ai)}</p>
      {lage === 'ownNoKey' && (
        <button onClick={onSetup} className={aiButton()}>
          {pc === 'none' ? t('Einrichten') : t('KI am Handy einrichten')}
        </button>
      )}
      {lage === 'ownNoKey' && pc === 'none' && (
        <button
          onClick={() => {
            onClose()
            window.dispatchEvent(new Event('kandleos:pair'))
          }}
          className="min-h-11 w-full text-accent-soft"
        >
          {t('Oder mit dem PC koppeln')}
        </button>
      )}
      {lage === 'noKey' &&
        (IS_MOBILE ? (
          <p className="mt-2 text-[11px] leading-snug text-muted">{t('Einrichten geht nur am PC: Pfeil am KI-Knopf → Reiter „KI-Analyse“ → Einrichten.')}</p>
        ) : (
          <button onClick={onSetup} className={aiButton()}>
            {t('Einrichten')}
          </button>
        ))}
    </>
  )
}
