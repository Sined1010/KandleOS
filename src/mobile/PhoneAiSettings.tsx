import { Check, ChevronDown, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { modelName, modelsFor, providerById } from '../shared/agents'
import { t } from '../shared/i18n'
import { ipcError } from '../renderer/src/lib/format'
import { PAGE } from '../renderer/src/lib/platform'
import { useStore } from '../renderer/src/store/useStore'
import ActionMenu from './ActionMenu'
import { CLOUD, OWN_RUNS, useOwnRunning, type CloudProvider } from './aiRoute'
import { ask } from './MessageBox'
import { KandleNative } from './native'
import { phoneKeys, useStoredKeys } from './phoneKeys'
import Tap from './Tap'
import { useBack } from './useBack'

const FIELD = 'min-h-11 w-full min-w-0 rounded-lg bg-bg px-2.5 text-slate-200 outline-none ring-1 ring-line'

/** Deletes a stored key after a question; gives the error text, '' without one. */
export async function removeKey(provider: CloudProvider): Promise<string> {
  if (!(await ask(t('API-Key für {provider} von diesem Handy löschen?', { provider: t(providerById(provider).label) }), t('Löschen'), { danger: true }))) return ''
  return phoneKeys().then((k) => k.remove(provider)).then(() => '', ipcError)
}

/** The phone's own AI (without the PC), a page over the KI menu or the analysis panel: cloud provider, model and key. */
export default function PhoneAiSettings({ onClose }: { onClose(): void }) {
  const phoneAi = useStore((s) => s.phoneAi)
  const setPhoneAi = useStore((s) => s.setPhoneAi)
  const provider = phoneAi?.provider ?? CLOUD[0]
  const model = phoneAi?.model ?? modelsFor(provider).deep
  const label = t(providerById(provider).label)
  const stored = useStoredKeys(true)
  const running = useOwnRunning((s) => s.running)
  const [key, setKey] = useState('')
  const pasted = useRef(false)
  const [error, setError] = useState('')
  const [models, setModels] = useState(false)
  useBack('phone-ai', true, onClose)

  const pick = (id: CloudProvider) => {
    // A tap on the chosen one keeps its model.
    if (id === provider) return
    // A key typed for one provider must not be saved for (and sent to) another.
    setKey('')
    setError('')
    setPhoneAi({ provider: id, model: modelsFor(id).deep })
  }
  const save = async () => {
    const value = key.trim()
    setKey('')
    setError('')
    try {
      await (await phoneKeys()).set(provider, value)
      // Any app coming to the front could read the key there.
      if (pasted.current) void KandleNative.clearClipboard().catch(() => {})
      pasted.current = false
    } catch (e) {
      setError(ipcError(e))
    }
  }

  return (
    <div className={PAGE?.backdrop}>
      <div role="dialog" aria-modal="true" aria-labelledby="phone-ai-title" className={PAGE?.dialog}>
        <div className={`${PAGE?.head} flex items-center justify-between`}>
          <h2 id="phone-ai-title" className="text-base font-semibold text-white">
            {t('KI am Handy einrichten')}
          </h2>
          <button type="button" onClick={onClose} className="mobile-icon -mr-2" aria-label={t('Schließen')}>
            <X size={22} />
          </button>
        </div>
        <p className="text-xs text-muted">{t('Nur Cloud-Anbieter. Der Schlüssel bleibt verschlüsselt auf diesem Handy.')}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {CLOUD.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={provider === id}
              onClick={() => pick(id)}
              className={`flex min-h-11 items-center gap-1 rounded-lg px-3 ${provider === id ? 'bg-accent/14 text-accent-soft' : 'text-muted ring-1 ring-line'}`}
            >
              {t(providerById(id).label)}
              {stored?.[id] && <Check size={15} className="text-up" aria-label={t('Key gespeichert')} />}
            </button>
          ))}
        </div>
        <p id="phone-ai-model" className="mt-3 text-xs text-muted">
          {t('Modell')}
        </p>
        <Tap opens onTap={() => setModels(true)} aria-haspopup="menu" aria-expanded={models} aria-labelledby="phone-ai-model phone-ai-chosen" className={`${FIELD} flex items-center justify-between text-left`}>
          <span id="phone-ai-chosen" className="truncate">{modelName(model)}</span>
          <ChevronDown size={18} aria-hidden className="shrink-0 text-muted" />
        </Tap>
        <label className="mt-3 block text-xs text-muted" htmlFor="phone-ai-key">
          {t('API-Key für {provider}', { provider: label })}
        </label>
        {stored?.[provider] && (
          <div className="flex items-center justify-between">
            <p role="status" className="inline-flex items-center gap-1 text-up">
              <Check size={15} /> {t('Key gespeichert')}
            </p>
            <button type="button" disabled={running} onClick={() => void removeKey(provider).then(setError)} className="min-h-11 px-3 text-down-soft disabled:opacity-40">
              {t('Löschen')}
            </button>
          </div>
        )}
        <div className="flex gap-2">
          <input
            id="phone-ai-key"
            type="password"
            value={key}
            // Also a keyboard's own clipboard button, which sends no paste event.
            onChange={(e) => {
              if (e.target.value.length > key.length + 8) pasted.current = true
              setKey(e.target.value)
            }}
            placeholder={stored?.[provider] ? t('Neuen API-Key einfügen') : t('API-Key einfügen')}
            spellCheck={false}
            autoComplete="off"
            className={FIELD}
          />
          <button type="button" disabled={running || !key.trim()} onClick={() => void save()} className="min-h-11 shrink-0 rounded-lg px-3 text-slate-300 ring-1 ring-line disabled:opacity-40">
            {t('Speichern')}
          </button>
        </div>
        {running && <p role="status" className="mt-2 text-xs text-muted">{t(OWN_RUNS)}</p>}
        {error && (
          <p role="alert" className="mt-2 text-down-soft">
            {error}
          </p>
        )}
      </div>
      {models && (
        <ActionMenu
          title={`${t('Modell')} · ${label}`}
          onClose={() => setModels(false)}
          items={[...new Set([...providerById(provider).deep, model])].map((m) => ({ label: modelName(m), on: m === model, onPick: () => setPhoneAi({ provider, model: m }) }))}
        />
      )}
    </div>
  )
}
