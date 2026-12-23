import test from 'node:test'
import assert from 'node:assert/strict'
import { atMostEvery, oneAtATime } from './atMostEvery.ts'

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

test('one at a time: calls meanwhile share one more run, begun after the first ended; a failed run holds up none', async () => {
  let n = 0
  let going = 0
  const run = oneAtATime(async () => {
    assert.equal(++going, 1)
    await new Promise((ok) => setTimeout(ok, 5))
    going--
    if (++n === 1) throw new Error('first')
    return n
  })
  const first = run()
  await new Promise((ok) => setTimeout(ok, 1))
  const later = [run(), run()]
  await assert.rejects(first, /first/)
  assert.deepEqual([await Promise.all(later), await run()], [[2, 2], 3])
})
