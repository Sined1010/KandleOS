import { Check, ChevronDown } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { localUrlOf, MODEL_RE, modelName, modelsFor, PROVIDERS, providerById, providerName, SERVER_URL_RE, type ProviderId } from '../../../../shared/agents'
import { t } from '../../../../shared/i18n'
import { useLocalModels } from '../../lib/localModels'
import { useStore } from '../../store/useStore'

const ROW = 'flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-line'

/** The PC's AI model as a large field; a click unfolds the providers (tabs) and their models. Choosing one also sets the provider. */
export default function ModelField({ keys, checking, disabled, info, onSetup }: {
  /** Stored keys by provider. */
  keys: Record<string, boolean> | null | undefined
  /** Whether a key is there is still being asked. */
  checking: boolean
  disabled: boolean
  /** Cost and duration of one analysis. */
  info: string
  onSetup(): void
}) {
  const config = useStore((s) => s.agentsConfig)
  const setConfig = useStore((s) => s.setAgentsConfig)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<ProviderId>(config.provider)
  const [typed, setTyped] = useState<string | null>(null)
  const field = useRef<HTMLButtonElement>(null)
  const title = useId()
  // A run closes the list; it must not unfold by itself afterwards.
  if (disabled && open) setOpen(false)
  const provider = providerById(config.provider)
  const model = modelsFor(config.provider, config.models[config.provider]).deep
  const shown = providerById(tab)
  // Asked only while the list is open.
  const url = localUrlOf(tab, config)
  const local = useLocalModels(tab, open ? url : '')
  // A local server's own list replaces the examples; the set model stays in the list, also a typed one.
  const set = config.models[tab]?.deep
  const list = [...new Set([...(local?.length ? local : shown.deep), ...(set ? [set] : [])])]
  const localHint = shown.keyEnv
    ? ''
    : local === null || !SERVER_URL_RE.test(url)
      ? t('Der lokale Server antwortet nicht. Adresse unter „Einrichtung ändern“ prüfen.')
      : local?.length === 0
        ? tab === 'lmstudio'
          ? t('LM Studio läuft, aber es ist noch kein Modell geladen.')
          : t('Ollama läuft, aber es ist noch kein Modell installiert („ollama pull qwen3“).')
        : ''
  const hasKey = !provider.keyEnv || !!keys?.[provider.id]

  const pick = (deep: string) => {
    setConfig({ provider: tab, models: { ...config.models, [tab]: { ...modelsFor(tab, config.models[tab]), deep } } })
    setOpen(false)
    setTyped(null)
    field.current?.focus()
  }
  return (
    <div>
      <p id={title} className="mb-1 text-[11px] text-muted">
        {t('KI-Modell')}
      </p>
      <button
        ref={field}
        onClick={() => {
          setOpen(!open)
          setTab(config.provider)
          setTyped(null)
        }}
        disabled={disabled}
        aria-expanded={open}
        aria-describedby={title}
        className="flex w-full items-center gap-2.5 rounded-lg bg-bg px-2.5 py-2 text-left ring-1 ring-accent/60 enabled:hover:bg-line disabled:opacity-60"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-white">{modelName(model)}</span>
          <span className="block text-[11px] leading-snug text-muted">
            {providerName(config.provider, model)} · {info}
            {!checking && (hasKey ? provider.keyEnv && <span className="text-up"> · {t('bereit')}</span> : <span className="text-amber-300"> · {t('API-Key fehlt')}</span>)}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1 font-semibold text-accent-soft">
          {t('Wechseln')}
          <ChevronDown size={14} className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
        </span>
      </button>
      {open && (
        <div className="mt-1.5 overflow-hidden rounded-lg bg-bg ring-1 ring-line">
          <div className="flex flex-wrap gap-1 border-b border-line p-1.5">
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  setTab(p.id)
                  setTyped(null)
                }}
                aria-pressed={tab === p.id}
                className={`flex items-center gap-1 rounded-md px-2 py-1 ${tab === p.id ? 'bg-accent/14 text-accent-soft' : 'text-muted hover:bg-line hover:text-white'}`}
              >
                {t(p.label)}
                {p.keyEnv && keys?.[p.id] && <Check size={11} className="text-up" aria-label={t('Key gespeichert')} />}
              </button>
            ))}
          </div>
          {localHint && <p className="px-2.5 pt-1.5 text-[11px] leading-snug text-amber-300">{localHint}</p>}
          {list.map((m) => {
            const chosen = tab === config.provider && m === model
            return (
              <button key={m} onClick={() => pick(m)} aria-pressed={chosen} className={`${ROW} ${chosen ? 'bg-accent/14 text-accent-soft' : 'text-white'}`}>
                <Check size={13} className={chosen ? '' : 'invisible'} aria-hidden />
                <span className="min-w-0 flex-1 truncate font-semibold">{modelName(m)}</span>
                {shown.keyEnv && m === shown.deep[0] && <span className="text-[11px] text-muted">{t('Voreinstellung')}</span>}
              </button>
            )
          })}
          <div className="border-t border-line">
            {typed === null ? (
              <button onClick={() => setTyped('')} className={`${ROW} pl-[31px] text-accent-soft`}>
                {t('Anderes Modell eintippen …')}
              </button>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (MODEL_RE.test(typed.trim())) pick(typed.trim())
                }}
                className="flex gap-1.5 p-1.5"
              >
                <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} aria-label={t('Anderes Modell eintippen …')} className="min-w-0 flex-1 rounded-md bg-panel px-2 py-1 text-slate-200 outline-none ring-1 ring-line focus:ring-accent" />
                <button disabled={!MODEL_RE.test(typed.trim())} className="rounded-md bg-brand px-2.5 font-semibold text-white disabled:opacity-40">
                  {t('Übernehmen')}
                </button>
              </form>
            )}
            <button
              onClick={() => {
                // The provider may change there.
                setOpen(false)
                onSetup()
              }}
              className={`${ROW} pl-[31px] text-accent-soft`}
            >
              {t('Einrichtung ändern')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
