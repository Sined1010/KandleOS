import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createChartTap } from './chartTap.ts'

test('a short still touch is a tap, a moved or held one is not', () => {
  const c = createChartTap()
  c.down(1, 100, 100, 0)
  c.move(1, 106, 106, 60)
  assert.equal(c.up(1, 120), true)
  c.down(2, 100, 100, 0)
  c.move(2, 100, 111, 40)
  c.move(2, 100, 100, 80)
  assert.equal(c.up(2, 120), false)
  c.down(3, 100, 100, 0)
  assert.equal(c.up(3, 500), false)
})

test('two fingers never tap, whichever leaves first; the next touch counts again', () => {
  for (const [first, last] of [[1, 2], [2, 1]]) {
    const c = createChartTap()
    c.down(1, 100, 100, 0)
    c.down(2, 200, 200, 10)
    assert.equal(c.up(first, 50), false)
    c.down(3, 150, 150, 55)
    assert.equal(c.up(3, 58), false)
    assert.equal(c.up(last, 60), false)
    c.down(4, 100, 100, 100)
    assert.equal(c.up(4, 150), true)
  }
})

test('a touch the browser took over is no tap, and does not block the next one', () => {
  const c = createChartTap()
  c.down(1, 100, 100, 0)
  c.cancel(1)
  c.down(2, 100, 100, 100)
  assert.equal(c.up(2, 150), true)
})

/** A swipe of 200 px in `ms`, lifted at once. */
const swipe = (c: ReturnType<typeof createChartTap>, ms: number) => {
  c.down(1, 300, 100, 0)
  for (let i = 1; i <= 10; i++) c.move(1, 300 - 20 * i, 100, (ms / 10) * i)
  assert.equal(c.up(1, ms), false)
}
const tapAt = (c: ReturnType<typeof createChartTap>, t: number) => {
  c.down(2, 100, 100, t)
  return c.up(2, t + 60)
}

test('a finger that stops the rolling chart is no tap; the next one is', () => {
  const c = createChartTap()
  swipe(c, 100) // 2 px per ms
  assert.equal(tapAt(c, 400), false)
  assert.equal(tapAt(c, 700), true)
})

test('a tap counts once the chart has rolled out, and right after a slow or held move', () => {
  const c = createChartTap()
  swipe(c, 100)
  assert.equal(tapAt(c, 1500), true)
  swipe(c, 2000) // 0.1 px per ms: the chart does not roll
  assert.equal(tapAt(c, 2100), true)
  c.down(1, 300, 100, 0)
  c.move(1, 100, 100, 100)
  c.up(1, 400) // rested before lifting
  assert.equal(tapAt(c, 450), true)
})
