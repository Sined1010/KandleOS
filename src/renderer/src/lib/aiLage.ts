import { useEffect, useState } from 'react'
import { aiLage, modelsFor, providerById, type AiLage, type Provider } from '../../../shared/agents'
import { CLOUD, useAiRoute, useOwnWay, whyOwn } from '../../../mobile/aiRoute'
import { useStoredKeys } from '../../../mobile/phoneKeys'
import { useStore } from '../store/useStore'
import { useAiRun } from './aiRun'
import { usePcStatus } from './pcStatus'
import { IS_MOBILE } from './platform'

/** Where the own analysis stands and what it runs with: on the phone's own way its own provider and model. `why`: why a paired phone runs it itself (whyOwn). */
export type AiState = { lage: AiLage; provider: Provider; model: string; pc: 'none' | 'online' | 'offline'; why: ReturnType<typeof whyOwn> }

/**
 * Where the own analysis stands, for the KI menu and its panel. Asks when `active` turns on, when the phone's link
 * changes, after a run and when `again` changes (the setup closed); not on every chart render, as each keys() call
 * decrypts the key file in main.
 */
export function useAiLage(active: boolean, again?: unknown): AiState & { /** The PC's stored keys by provider. */ keys: Record<string, boolean> | null | undefined } {
  const config = useStore((s) => s.agentsConfig)
  const phoneAi = useStore((s) => s.phoneAi)
  const pc = usePcStatus((s) => s.state)
  const pcId = usePcStatus((s) => s.pcId)
  const { route, pcOld, pcFailed } = useAiRoute()
  const running = useAiRun((s) => s.step !== null)
  const own = useOwnWay()
  const phoneKeys = useStoredKeys(active && own)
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
  }, [active, pc, pcId, running, again])

  const ownId = phoneAi?.provider ?? CLOUD[0]
  const provider = providerById(own ? ownId : config.provider)
  const hasKey = own ? phoneKeys?.[ownId] : keys && (!provider.keyEnv || !!keys[provider.id])
  return {
    lage: aiLage({ mobile: IS_MOBILE, pc, route, pcOld, hasKey, running }),
    provider,
    model: own ? (phoneAi?.model ?? modelsFor(ownId).deep) : modelsFor(config.provider, config.models[config.provider]).deep,
    pc,
    why: whyOwn(pc, { pcOld, pcFailed }),
    keys
  }
}
