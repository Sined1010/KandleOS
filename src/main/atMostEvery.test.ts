import test from 'node:test'
import assert from 'node:assert/strict'
import { atMostEvery } from './atMostEvery.ts'

test('many calls: one at once, then at most one every 2 s, the last one never lost', (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let n = 0
  const tell = atMostEvery(2000, () => n++)
  for (let i = 0; i < 5; i++) tell()
  assert.equal(n, 1)
  ctx.mock.timers.tick(1999)
  tell()
  assert.equal(n, 1)
  ctx.mock.timers.tick(1)
  assert.equal(n, 2)
  // Nothing more to tell; and a call soon after the last one waits as well.
  ctx.mock.timers.tick(1000)
  tell()
  assert.equal(n, 2)
  ctx.mock.timers.tick(1000)
  assert.equal(n, 3)
  ctx.mock.timers.tick(10_000)
  assert.equal(n, 3)
  tell()
  assert.equal(n, 4)
})
