import { Check } from 'lucide-react'
import { useState } from 'react'
import { modelName, modelsFor, providerById } from '../shared/agents'
import { t } from '../shared/i18n'
import { ipcError } from '../renderer/src/lib/format'
import { useStore } from '../renderer/src/store/useStore'
import { CLOUD } from './aiRoute'

const FIELD = 'w-full rounded-md bg-bg px-1.5 py-1 text-slate-200 outline-none ring-1 ring-line'
// As on the PC (agents.setKey): printable ASCII, no spaces.
const KEY_RE = /^[\x21-\x7e]{1,300}$/

/** The phone's own AI (without the PC): cloud provider, model and key; the key goes straight to the encrypted store. */
export default function PhoneAiSettings() {
  const phoneAi = useStore((s) => s.phoneAi)
  const setPhoneAi = useStore((s) => s.setPhoneAi)
  const provider = phoneAi?.provider ?? CLOUD[0]
  const model = phoneAi?.model ?? modelsFor(provider).deep
  const [key, setKey] = useState('')
  // The provider the last key was saved for: "saved" never stands under another one.
  const [savedFor, setSavedFor] = useState<string | null>(null)
  const [error, setError] = useState('')

  const save = async () => {
    const value = key.trim()
    setKey('')
    setSavedFor(null)
    if (!KEY_RE.test(value)) return setError(t('Ungültiger Schlüssel'))
    try {
      // Loaded here: native.ts pulls in Capacitor, which the PC window must not load.
      await (await import('./native')).KandleNative.secureSet({ name: `ai-${provider}`, value })
      setError('')
      setSavedFor(provider)
    } catch (e) {
      setError(ipcError(e))
    }
  }

  return (
    <div className="space-y-1.5 rounded-lg bg-bg p-2 ring-1 ring-line">
      <p className="text-[11px] leading-snug text-muted">{t('Nur Cloud-Anbieter. Der Schlüssel bleibt verschlüsselt auf diesem Handy.')}</p>
      <div className="flex flex-wrap gap-1">
        {CLOUD.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={provider === id}
            onClick={() => setPhoneAi({ provider: id, model: modelsFor(id).deep })}
            className={`rounded-md px-2 py-1 ${provider === id ? 'bg-accent/14 text-accent-soft' : 'text-muted hover:bg-line hover:text-white'}`}
          >
            {t(providerById(id).label)}
          </button>
        ))}
      </div>
      <select value={model} onChange={(e) => setPhoneAi({ provider, model: e.target.value })} className={FIELD} aria-label={t('Modell für Entscheidungen')}>
        {[...new Set([model, ...providerById(provider).deep])].map((m) => (
          <option key={m} value={m}>
            {modelName(m)}
          </option>
        ))}
      </select>
      <div className="flex gap-1.5">
        <input
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={t('API-Key einfügen')}
          aria-label={t('API-Key für {provider}', { provider: t(providerById(provider).label) })}
          spellCheck={false}
          autoComplete="off"
          className={FIELD}
        />
        <button type="button" disabled={!key.trim()} onClick={() => void save()} className="rounded-md bg-brand px-2.5 font-semibold text-white disabled:opacity-40">
          {t('Speichern')}
        </button>
      </div>
      {savedFor === provider && (
        <p className="inline-flex items-center gap-0.5 text-up">
          <Check size={12} /> {t('gespeichert')}
        </p>
      )}
      {error && <p className="text-down">{error}</p>}
    </div>
  )
}
