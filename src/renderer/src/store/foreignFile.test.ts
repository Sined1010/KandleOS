// A stored state from a foreign backup must not stop the app at every start (security review 24.12.).
import { registerHooks } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'

registerHooks({
  resolve: (name, context, next) =>
    /fileStorage$/.test(name)
      ? { url: `data:text/javascript,${encodeURIComponent('export const fileStorage = () => ({ getItem: () => null, setItem() {}, removeItem() {}, stopped: () => false })')}`, shortCircuit: true }
      : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const g = globalThis as Record<string, unknown>
g.window = { api: new Proxy({}, { get: () => async () => null }), addEventListener() {} }
g.document = { documentElement: {}, addEventListener() {} }
const { useStore } = await import('./useStore.ts')
const { migrate, merge } = useStore.persist.getOptions()

test('a v3 file with many tabs and empty drawing lists does not multiply (it filled the memory at every start)', () => {
  const tabs = Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, symbol: 'AAPL', timeframe: '1D', range: null }))
  const line = [{ id: 'd', type: 'hline', price: 1 }]
  const drawings = { AAPL: line, ...Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`S${i}`, []])) }
  const out = migrate!({ tabs, drawings }, 3) as unknown as { drawings: Record<string, unknown> }
  assert.deepEqual(out.drawings, { 't0:AAPL': line, 't1:AAPL': line, 't2:AAPL': line })
})

test('broken analysis settings fall back to the defaults, good ones stay (the chart was gone in every tab)', () => {
  const now = useStore.getState()
  const load = (agentsConfig: unknown) => (merge!({ agentsConfig }, now) as typeof now).agentsConfig
  assert.deepEqual(load({ models: null, analysts: 5, provider: 'x' }), now.agentsConfig)
  // Every setting there is, none at its default: a new one checkAgentsConfig does not know would be reset at every start.
  const own: Required<typeof now.agentsConfig> = {
    provider: 'openai', models: { openai: { deep: 'gpt-6-sol', quick: 'gpt-6-sol' }, ollama: { deep: 'a', quick: 'b' } }, analysts: ['news'], debateRounds: 3,
    followUp: false, ollamaUrl: 'http://localhost:1', lmstudioUrl: 'http://localhost:2', localContext: 32_000
  }
  for (const k of Object.keys(now.agentsConfig) as (keyof typeof own)[]) assert.notDeepEqual(own[k], now.agentsConfig[k], k)
  assert.deepEqual(load(own), own)
})

test('a stored folder named like an order list gets its own id at the start; an impossible symbol is not added', () => {
  const now = useStore.getState()
  const folder = (id: string) => ({ id, name: id, symbols: ['AAPL'], collapsed: false })
  const s = merge!({ folders: [folder('folders'), folder('mine')] }, now) as typeof now
  assert.deepEqual(s.folders.map((f) => f.name), ['folders', 'mine'])
  assert.notEqual(s.folders[0].id, 'folders')
  assert.equal(s.folders[1].id, 'mine')
  const id = now.folders[0].id
  now.addToFolder(id, 'A:B')
  now.addToFolder(id, 'BRK.B')
  const symbols = useStore.getState().folders[0].symbols
  assert.deepEqual([symbols.includes('A:B'), symbols.includes('BRK.B')], [false, true])
})

test('odd forecast settings and a check time in the future fall back; own ones stay', () => {
  const now = useStore.getState()
  const load = (p: object) => merge!(p, now) as typeof now
  assert.deepEqual(load({ forecastRun: { horizon: 0, backtestRuns: 1e9, calibrate: 'x' } }).forecastRun, now.forecastRun)
  const own: typeof now.forecastRun = { horizon: 16, backtestRuns: 10, calibrate: true, autoUpdate: true, archive: false }
  assert.deepEqual(load({ forecastRun: own }).forecastRun, own)
  const odd = load({ updateCheckedAt: Date.now() + 9e9, updateLatest: '<b>' })
  assert.deepEqual([odd.updateCheckedAt, odd.updateLatest], [0, null])
  const good = load({ updateCheckedAt: 5, updateLatest: '1.2.0' })
  assert.deepEqual([good.updateCheckedAt, good.updateLatest], [5, '1.2.0'])
})
