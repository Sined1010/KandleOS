// "Arm again" on a reached alarm, with the store and the alarm check as the app runs them; only the store's file is a stand-in.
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
const { setQuotes, useQuotes, useStore } = await import('./useStore.ts')
const { createAlarmWatch } = await import('../lib/alarmCore.ts')
const { alarmClock, newAlarm } = await import('../../../shared/alarms.ts')

test('a fixed alarm armed again waits for the next touch from where the price is now, as a new one does', async () => {
  const told: string[] = []
  const watch = createAlarmWatch({
    alarms: () => useStore.getState().alarms,
    update: (fn) => useStore.setState((s) => ({ alarms: fn(s.alarms) })),
    checkable: () => true,
    loadBars: async () => ({ candles: [], stale: false }),
    notify: async (a) => void told.push(a.op),
    collect: async () => {}
  })
  let time = Math.floor(Date.now() / 1000)
  const clock = () => alarmClock(useQuotes.getState().quotes.AAPL)
  const price = async (p: number) => {
    setQuotes({ AAPL: { price: p, changePct: 0, time: ++time } })
    await watch.onPrice('AAPL', p, clock())
  }
  const rearm = () => useStore.getState().rearmAlarm(useStore.getState().alarms[0].id, clock())
  await price(95)
  const a = newAlarm('AAPL', 100, 95, time)
  assert.ok(a !== 'at-price')
  useStore.getState().addAlarm(a)
  await price(105)
  assert.deepEqual(told, ['above'])

  rearm()
  await price(106)
  assert.deepEqual(told, ['above'])
  await price(99)
  assert.deepEqual(told, ['above', 'below'])

  // Armed again below the price it waits for: the direction turns back.
  rearm()
  await price(98)
  assert.deepEqual(told, ['above', 'below'])
  await price(101)
  assert.deepEqual(told, ['above', 'below', 'above'])
})

test('armed again exactly at its price an alarm would fire at the next tick: it stays off and says why, as a new one does', () => {
  const at = Math.floor(Date.now() / 1000)
  setQuotes({ MSFT: { price: 100, changePct: 0, time: at } })
  const done = { id: 'm', symbol: 'MSFT', op: 'above' as const, price: 100, createdAt: at - 60, triggeredAt: at - 5, triggeredPrice: 100 }
  useStore.setState({ alarms: [done] })
  assert.equal(useStore.getState().rearmAlarm('m', at), 'at-price')
  assert.deepEqual(useStore.getState().alarms, [done])
  setQuotes({ MSFT: { price: 101, changePct: 0, time: at + 1 } })
  assert.equal(useStore.getState().rearmAlarm('m', at), undefined)
  assert.deepEqual(useStore.getState().alarms.map((a) => [a.op, a.triggeredAt]), [['below', undefined]])
})
