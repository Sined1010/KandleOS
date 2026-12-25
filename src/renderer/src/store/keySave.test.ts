// The Finnhub key that cannot be saved, with the store as the app runs it; only the store's file is a stand-in.
import { registerHooks } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'

registerHooks({
  resolve: (name, context, next) =>
    /fileStorage$/.test(name)
      ? { url: `data:text/javascript,${encodeURIComponent('export const fileStorage = () => ({ getItem: () => null, setItem() {}, removeItem() {}, stopped: () => false })')}`, shortCircuit: true }
      : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const told: string[][] = []
const api: Record<string, unknown> = {
  keySet: async (key: string) => {
    if (key === 'held') throw new Error("Error invoking remote method 'key:set': Error: EBUSY: resource busy")
  },
  notify: (...a: string[]) => told.push(a)
}
const g = globalThis as Record<string, unknown>
g.window = { api: new Proxy(api, { get: (o, k) => o[k as string] ?? (async () => null) }), addEventListener() {} }
g.document = { documentElement: {}, addEventListener() {} }
const { useStore } = await import('./useStore.ts')
const { setLang } = await import('../../../shared/i18n.ts')

test('a Finnhub key that could not be saved is said, it would be the old one again after a restart', async () => {
  setLang('de')
  useStore.getState().setFinnhubKey('works')
  useStore.getState().setFinnhubKey('held')
  await new Promise((ok) => setTimeout(ok, 0))
  assert.deepEqual(told, [['Speichern fehlgeschlagen', 'EBUSY: resource busy']])
})
