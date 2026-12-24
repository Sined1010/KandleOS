import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Candle } from '../../../shared/types.ts'

// The renderer's imports leave out ".ts", which only the bundler resolves.
registerHooks({
  resolve: (name, context, next) => next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const { VolumeProfileView } = await import('./volumeProfileView.ts')

test('late volume of an earlier bar reaches the profile; a tick that changes nothing in view computes nothing again', () => {
  const bars: Candle[] = [1, 2, 3].map((time) => ({ time, open: 10, high: 12, low: 8, close: 11, volume: 5 }))
  const view = new VolumeProfileView(4)
  const chart = { timeScale: () => ({ getVisibleRange: () => ({ from: 1, to: 3 }) }) }
  view.attached({ chart, series: {}, requestUpdate: () => {} } as unknown as Parameters<typeof view.attached>[0])
  const total = () => {
    const p = view.profile()
    assert.ok(p && p !== 'none')
    return Math.round(p.rows.reduce((a, b) => a + b, 0))
  }
  view.setCandles(bars)
  assert.equal(total(), 15)
  const before = view.profile()
  view.setCandles([...bars.slice(0, 2), { ...bars[2] }])
  assert.equal(view.profile(), before)
  view.setCandles([bars[0], { ...bars[1], volume: 50 }, bars[2]])
  assert.equal(total(), 60)
})
