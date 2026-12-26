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

test('a sync that brings nothing new leaves the lists as they are, so nothing is drawn again; a change still arrives', async () => {
  const line = { id: 'd1', type: 'hline', price: 2 }
  const key = `${useStore.getState().tabs[0].id}:BTCUSDT`
  const s = useStore.getState()
  const pc = { slice: { folders: s.folders, pinned: s.pinned, names: s.names, tabs: s.tabs, drawings: { [key]: [line] }, charts: s.charts, indicators: s.indicators, alarms: s.alarms }, sync: emptySync() }
  const call = async (_op: string, args: unknown) => {
    const out = answerSync(pc.slice as never, pc.sync, 'dev', checkSyncRequest(JSON.parse(JSON.stringify(args)))!, Date.now(), { fromPhone: 'x', clash: 'y' })
    pc.slice = out.slice as never
    pc.sync = out.sync
    return JSON.parse(JSON.stringify(out.reply))
  }
  const sync = () => syncWithPc('pc2', call as never, () => true)
  await sync()
  const before = useStore.getState()
  assert.equal(before.drawings[key]?.length, 1)
  await sync()
  const after = useStore.getState()
  assert.equal(after.drawings, before.drawings)
  assert.equal(after.tabs, before.tabs)
  assert.notEqual(after.sync, before.sync)
  pc.slice = { ...pc.slice, drawings: { [key]: [line, { ...line, id: 'd2' }] } }
  await sync()
  assert.equal(useStore.getState().drawings[key].length, 2)
})
