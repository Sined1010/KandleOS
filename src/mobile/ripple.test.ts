import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRipple } from './ripple.ts'

/** A touch with a manual clock: `later()` runs the pending timer. */
function setup() {
  const log: string[] = []
  let pending: (() => void) | null = null
  const r = createRipple({
    show: () => log.push('show'),
    stop: () => log.push('stop'),
    setTimer: (fn) => ((pending = fn), 1),
    clearTimer: () => (pending = null)
  })
  return { log, r, later: () => pending?.() }
}

test('a quick tap waves once, on lifting the finger', () => {
  const { log, r, later } = setup()
  r.down(0, 0, true)
  assert.deepEqual(log, [])
  r.up()
  later()
  assert.deepEqual(log, ['show'])
})

test('a resting finger waves before it lifts, and only once', () => {
  const { log, r, later } = setup()
  r.down(0, 0, true)
  later()
  r.up()
  assert.deepEqual(log, ['show'])
})

test('scrolling makes no wave', () => {
  const { log, r, later } = setup()
  r.down(0, 0, true)
  r.move(0, 11)
  later()
  r.up()
  assert.deepEqual(log, [])
})

test('a wave already running stops when the finger starts to scroll or the browser takes the touch', () => {
  for (const leave of ['move', 'cancel'] as const) {
    const { log, r, later } = setup()
    r.down(0, 0, true)
    later()
    if (leave === 'move') r.move(0, 11)
    else r.cancel()
    assert.deepEqual(log, ['show', 'stop'])
  }
})

test('a small wobble of the finger is still a tap', () => {
  const { log, r } = setup()
  r.down(0, 0, true)
  r.move(6, 6)
  r.up()
  assert.deepEqual(log, ['show'])
})

test('outside scrolling lists the wave starts at once, and lifting adds no second one', () => {
  const { log, r } = setup()
  r.down(0, 0, false)
  assert.deepEqual(log, ['show'])
  r.up()
  assert.deepEqual(log, ['show'])
})

test('after lifting, a late move or cancel does not cut the wave short', () => {
  const { log, r } = setup()
  r.down(0, 0, true)
  r.up()
  r.move(0, 50)
  r.cancel()
  assert.deepEqual(log, ['show'])
})
