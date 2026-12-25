// The phone's side of a sync, with the store it writes to (security audit 25.12.).
import { registerHooks } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'

registerHooks({
  resolve: (name, context, next) =>
    /fileStorage$/.test(name)
      ? { url: `data:text/javascript,${encodeURIComponent('export const fileStorage = () => ({ getItem: () => null, setItem() {}, removeItem() {}, isStopped: () => false })')}`, shortCircuit: true }
      : /MessageBox$/.test(name)
        ? { url: `data:text/javascript,${encodeURIComponent('export const tell = async () => {}, ask = async () => true')}`, shortCircuit: true }
        : next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const g = globalThis as Record<string, unknown>
g.window = { api: new Proxy({}, { get: () => async () => null }), addEventListener() {} }
g.document = { documentElement: {}, addEventListener() {} }
const { useStore } = await import('../store/useStore.ts')
const { syncWithPc } = await import('./sync.ts')
const { answerSync, checkSyncRequest, emptySync } = await import('../../../shared/sync.ts')

test('the answer of a PC unpaired meanwhile changes nothing on the phone', async () => {
  const pc = { folders: [{ id: 'f9', name: 'vom PC', symbols: ['MSFT'], collapsed: false }], pinned: [], names: {}, tabs: useStore.getState().tabs, drawings: {}, charts: [], indicators: useStore.getState().indicators, alarms: [] }
  const call = async (_op: string, args: unknown) => answerSync(pc as never, emptySync(), 'dev', checkSyncRequest(JSON.parse(JSON.stringify(args)))!, Date.now(), { fromPhone: 'x', clash: 'y' }).reply
  const names = () => useStore.getState().folders.map((f) => f.name)
  const before = names()
  await assert.rejects(syncWithPc('pc', call as never, () => false), /not-paired/)
  assert.deepEqual([names(), useStore.getState().sync.bases], [before, {}])
  await syncWithPc('pc', call as never, () => true)
  assert.ok(names().includes('vom PC'))
})
