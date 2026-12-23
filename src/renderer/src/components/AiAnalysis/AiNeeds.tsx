import { PC_OLD } from '../../../../mobile/aiRoute'
import type { AiLage, Provider } from '../../../../shared/agents'
import { t } from '../../../../shared/i18n'
import { IS_MOBILE } from '../../lib/platform'

/** What stands between the user and an analysis; empty when nothing does. */
export function lageText(lage: AiLage, provider: Provider): string {
  switch (lage) {
    case 'pair':
      return t('Die Analyse rechnet dein PC. Dafür das Handy einmal mit dem PC koppeln.')
    case 'pcOff':
      return t('PC nicht erreichbar – ist er an und im selben WLAN oder VPN?')
    case 'pcOld':
      return t(PC_OLD)
    case 'checking':
      return t('Prüfe …')
    case 'noKey':
      return t('Für {provider} ist noch kein API-Key hinterlegt.', { provider: t(provider.label) })
    default:
      return ''
  }
}

export const aiButton = (quiet = false): string =>
  `mt-2 w-full rounded-lg px-3 ${IS_MOBILE ? 'min-h-11' : 'py-1.5'} ${
    quiet ? 'text-slate-300 ring-1 ring-line hover:text-white' : 'bg-brand font-semibold text-white shadow-glow hover:brightness-110'
  }`

/** The same, with the way out of it: pair the phone, or set up the provider (on the PC only). */
export default function AiNeeds({ lage, provider, onSetup, onClose }: { lage: AiLage; provider: Provider; onSetup(): void; onClose(): void }) {
  return (
    <>
      <p role="status" className={lage === 'checking' ? 'text-muted' : 'text-slate-200'}>{lageText(lage, provider)}</p>
      {lage === 'pair' && (
        <button
          onClick={() => {
            onClose()
            window.dispatchEvent(new Event('kandleos:pair'))
          }}
          className={aiButton()}
        >
          {t('Koppeln')}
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
