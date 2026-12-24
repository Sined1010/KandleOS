import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { t } from '../shared/i18n.ts'
import { CLOUD, OWN_RUNS, useOwnRunning, type CloudProvider } from './aiRoute.ts'
import type { KandleNativePlugin } from './native.ts'

type KeyStore = Pick<KandleNativePlugin, 'secureGet' | 'secureSet' | 'secureRemove'>

// As on the PC (agents.setKey): printable ASCII, no spaces.
const KEY_RE = /^[\x21-\x7e]{1,300}$/

/** Counts the changes of the phone's AI keys, so whatever shows them asks again. */
export const usePhoneKeys = create<{ version: number }>(() => ({ version: 0 }))
const changed = () => usePhoneKeys.setState((s) => ({ version: s.version + 1 }))

/** An own run reads its key for every request: without it the rest of a run already paid for in part would fail. */
const refuseWhileRunning = () => {
  if (useOwnRunning.getState().running) throw new Error(t(OWN_RUNS))
}

/** The phone's own AI keys (SecureStore `ai-<provider>`). A key goes in here and never comes back out: has() says only whether one is there. */
export function createPhoneKeys(s: KeyStore) {
  return {
    has: async (): Promise<Record<CloudProvider, boolean>> =>
      Object.fromEntries(await Promise.all(CLOUD.map(async (p) => [p, !!(await s.secureGet({ name: `ai-${p}` })).value]))),
    set: async (p: CloudProvider, key: string): Promise<void> => {
      refuseWhileRunning()
      if (!KEY_RE.test(key)) throw new Error(t('Ungültiger Schlüssel'))
      await s.secureSet({ name: `ai-${p}`, value: key })
      changed()
    },
    remove: async (p: CloudProvider): Promise<void> => {
      refuseWhileRunning()
      const done = await s.secureRemove({ name: `ai-${p}` })
      changed()
      if (done && !done.saved) throw new Error(t('Der Key ließ sich nicht dauerhaft löschen und ist nach einem Neustart wieder da. Ist der Speicher voll?'))
    }
  }
}

// Loaded on use: native.ts pulls in Capacitor, which the PC window must not load.
export const phoneKeys = async () => createPhoneKeys((await import('./native.ts')).KandleNative)

type Stored = { version: number; keys: Record<CloudProvider, boolean> }
/** The answer, unless a key was changed since: a deleted key must not offer a start until the new answer is there. */
export const keysNow = (stored: Stored | undefined, version: number): Stored['keys'] | undefined => (stored?.version === version ? stored.keys : undefined)

/** Which providers have a key on this phone; undefined while asking, and at once after a change. */
export function useStoredKeys(active: boolean): Record<CloudProvider, boolean> | undefined {
  const version = usePhoneKeys((s) => s.version)
  const [stored, setStored] = useState<Stored>()
  useEffect(() => {
    if (!active) return
    let live = true
    void phoneKeys()
      .then((k) => k.has())
      // Unreadable counts as none: the setup then offers to enter it again.
      .catch(() => Object.fromEntries(CLOUD.map((p) => [p, false])) as Record<CloudProvider, boolean>)
      .then((keys) => live && setStored({ version, keys }))
    return () => {
      live = false
    }
  }, [active, version])
  return keysNow(stored, version)
}
