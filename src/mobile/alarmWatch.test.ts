// The hand-over of the armed alarms to Android's background check; Capacitor and the store's file are stand-ins.
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const g = globalThis as unknown as { paused: () => void; native: object; window: object; document: object }
const STAND_INS: Record<string, string> = {
  '@capacitor/app': `export const App = { addListener: async (name, f) => { if (name === 'pause') globalThis.paused = f; return { remove() {} } } }`,
  '@capacitor/core': 'export class WebPlugin {}; export const registerPlugin = () => globalThis.native, Capacitor = { isNativePlatform: () => true }, CapacitorHttp = {}',
  '@capacitor/filesystem': 'export const Directory = {}, Encoding = {}, Filesystem = {}'
}
registerHooks({
  resolve: (name, context, next) =>
    name.endsWith('.wav') ? { url: 'data:text/javascript,export default ""', shortCircuit: true } : STAND_INS[name] ? { url: `data:text/javascript,${encodeURIComponent(STAND_INS[name])}`, shortCircuit: true } : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
let titles: string[] = []
const bar: string[] = []
g.native = { takeTriggered: async () => ({ list: [] }), setAlarms: async (o: { alarms: { title: string }[] }) => (titles = o.alarms.map((a) => a.title)), cancelNotification: async () => void bar.push('cancel'), showNotification: async () => void bar.push('show') }
let keys = false
const api: Record<string, unknown> = { storeGet: () => null, keyGet: () => '', alpacaHasKeys: async () => keys, stockCandles: async () => { throw new Error('offline') } }
g.window = { api: new Proxy(api, { get: (o, k) => o[k as string] ?? (async () => null) }), addEventListener() {} }
g.document = { documentElement: {}, addEventListener() {}, visibilityState: 'visible' }
const { useStore } = await import('../renderer/src/store/useStore.ts')
const { startAlarmWatch } = await import('./alarmWatch.ts')

test('going to the background hands over what changed without an alarm changing: a key typed again, a name', async (t) => {
  const settled = () => new Promise((ok) => setTimeout(ok, 400))
  useStore.setState({ stockSource: 'alpaca', yahooExtra: false, names: { AAPL: 'Apple' }, alarms: [{ id: 'a', symbol: 'AAPL', op: 'above', price: 300, createdAt: Math.floor(Date.now() / 1000) }] })
  t.after(startAlarmWatch())
  await settled()
  assert.deepEqual(titles, [])
  keys = true
  g.paused()
  await settled()
  assert.equal(titles.length, 1)
  assert.match(titles[0], /Apple/)
  useStore.setState({ names: { AAPL: 'My apple' } })
  g.paused()
  await settled()
  assert.match(titles[0], /My apple/)
})

test('an alarm armed again on the PC and reached before the next sync loses its old notification, or the new one would come without a sound', (t) => {
  const reached = { id: '0f3a9b2c-1d4e-4f5a-8b6c-7d8e9f0a1b2c', symbol: 'AAPL', op: 'above' as const, price: 300, createdAt: 1000, triggeredAt: 2000, triggeredPrice: 300 }
  useStore.setState({ alarms: [reached] })
  t.after(startAlarmWatch())
  bar.length = 0
  // The same round again (a sync that brings nothing new) leaves it.
  useStore.setState({ alarms: [{ ...reached }] })
  assert.deepEqual(bar, [])
  useStore.setState({ alarms: [{ ...reached, createdAt: 3000, triggeredAt: 4000 }] })
  assert.deepEqual(bar, ['cancel'])
})
