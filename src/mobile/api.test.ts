// The notifications around a run of the phone's own analysis; Capacitor and the run itself are stand-ins.
import { registerHooks } from 'node:module'
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'

const g = globalThis as unknown as { native: object; window: object; document: { visibilityState: string }; runOwn: () => Promise<unknown>; __APP_VERSION__: string }
const STAND_INS: Record<string, string> = {
  '@capacitor/app': 'export const App = { addListener: async () => ({ remove() {} }) }',
  '@capacitor/core': 'export class WebPlugin {}; export const registerPlugin = () => globalThis.native, Capacitor = { isNativePlatform: () => true }, CapacitorHttp = {}',
  '@capacitor/filesystem': `const none = async () => { throw new Error('none') }
export const Directory = {}, Encoding = {}, Filesystem = { readFile: none, stat: none, readdir: none, writeFile: async () => {}, mkdir: async () => {}, rename: async () => {}, deleteFile: async () => {} }`,
  './MessageBox': 'export const tell = () => {}, askEither = async () => false',
  './ownRun': 'export const runOwn = () => globalThis.runOwn(), holdRuns = () => {}, setRunning = () => {}'
}
registerHooks({
  resolve: (name, context, next) =>
    name.endsWith('.wav') ? { url: 'data:text/javascript,export default ""', shortCircuit: true } : STAND_INS[name] ? { url: `data:text/javascript,${encodeURIComponent(STAND_INS[name])}`, shortCircuit: true } : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const calls: string[] = []
const answers: Record<string, unknown> = { secureGet: { value: null } }
g.native = new Proxy({}, { get: (_o, name: string) => async (o: { title?: string }) => (/Notification/.test(name) && calls.push([name, o.title].filter(Boolean).join(' ')), answers[name]) })
g.window = { addEventListener() {} }
g.document = { visibilityState: 'hidden' }
g.__APP_VERSION__ = '0.0.0'
const { setLang } = await import('../shared/i18n.ts')
setLang('de')
const { createMobileApi } = await import('./api.ts')
const { useAiRoute } = await import('./aiRoute.ts')
const api = await createMobileApi()
useAiRoute.setState({ route: 'own' })
const run = () => api.analysis.run({ method: 'technical', symbols: ['AAPL'], provider: 'anthropic', model: 'm' } as never, 'own')
beforeEach(() => void calls.splice(0))

test('a run on the phone takes the last notification off first: Android would change its text without a sound', async () => {
  g.runOwn = async () => (calls.push('run'), { id: '1' })
  await run()
  assert.deepEqual(calls, ['cancelNotification', 'run', 'showNotification Analyse AAPL fertig'])
})

test('a run on the phone that fails behind another app says so', async () => {
  g.runOwn = async () => { throw new Error('offline') }
  await assert.rejects(run(), /offline/)
  assert.deepEqual(calls, ['cancelNotification', 'showNotification Analyse AAPL abgebrochen'])
})

test('no notification of a failure the user sees or asked for', async () => {
  g.document.visibilityState = 'visible'
  g.runOwn = async () => { throw new Error('offline') }
  await assert.rejects(run())
  g.document.visibilityState = 'hidden'
  g.runOwn = async () => { await api.analysis.cancel(); throw new Error('cancelled') }
  await assert.rejects(run())
  assert.deepEqual(calls, ['cancelNotification', 'cancelNotification'])
})

test('a Finnhub key the phone could not delete for good (storage full) is an error, it would be back after a restart', async () => {
  await api.keySet('')
  answers.secureRemove = { saved: false }
  await assert.rejects(api.keySet(''), /nicht dauerhaft löschen/)
})
