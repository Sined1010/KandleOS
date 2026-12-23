import { useEffect, useState } from 'react'
import { aiLage, modelsFor, providerById, type AiLage, type Provider } from '../../../shared/agents'
import { useAiRoute } from '../../../mobile/aiRoute'
import { useStore } from '../store/useStore'
import { useAiRun } from './aiRun'
import { usePcStatus } from './pcStatus'
import { IS_MOBILE } from './platform'

/**
 * Where the own analysis stands, for the KI menu and its panel. Asks when `active` turns on, when the phone's link
 * changes, after a run and when `again` changes (the setup closed); not on every chart render, as each keys() call
 * decrypts the key file in main.
 */
export function useAiLage(active: boolean, again?: unknown): { lage: AiLage; provider: Provider; model: string; /** Stored keys by provider. */ keys: Record<string, boolean> | null | undefined } {
  const config = useStore((s) => s.agentsConfig)
  const pc = usePcStatus((s) => s.state)
  const { route, pcOld } = useAiRoute()
  const running = useAiRun((s) => s.step !== null)
  // undefined while asking, null when the phone's PC gave no answer.
  const [keys, setKeys] = useState<Record<string, boolean> | null | undefined>(undefined)

  useEffect(() => {
    if (!active || running) return
    let live = true
    // "No answer" is over once the PC is asked again.
    setKeys((k) => k ?? undefined)
    void (async () => {
      if (IS_MOBILE) {
        // First the way (api.ts keeps the one of a run in flight), then the PC's settings, which status() takes over.
        const there = await window.api.analysis.available().catch(() => false)
        if (!there || useAiRoute.getState().route !== 'pc') return live && setKeys(null)
        await window.api.agents.status()
      }
      const k = await window.api.agents.keys()
      if (live) setKeys(k)
    })().catch(() => live && setKeys(IS_MOBILE ? null : {}))
    return () => {
      live = false
    }
  }, [active, pc, running, again])

  const provider = providerById(config.provider)
  return {
    lage: aiLage({ mobile: IS_MOBILE, pc, own: route === 'own', pcOld, hasKey: keys && (!provider.keyEnv || !!keys[provider.id]), running }),
    provider,
    keys,
    model: modelsFor(config.provider, config.models[config.provider]).deep
  }
}
