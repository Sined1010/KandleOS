import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createPace, inTurn, pollGroups, pollInTurn } from './pollPace.ts'

const symbols = (n: number, suffix = '') => Array.from({ length: n }, (_, i) => `S${i}${suffix}`)

test('Yahoo is asked about one value a second at most: a long list is polled more slowly, a short one as before', () => {
  assert.deepEqual(pollGroups(symbols(10), 15_000, 'yahoo', false), [{ list: symbols(10), ms: 15_000 }])
  assert.deepEqual(pollGroups(symbols(100), 15_000, 'yahoo', false), [{ list: symbols(100), ms: 100_000 }])
  // A slower pace asked for stays.
  assert.deepEqual(pollGroups(symbols(30), 60_000, 'yahoo', false), [{ list: symbols(30), ms: 60_000 }])
})

test('with Alpaca and the Yahoo extra, the values Alpaca lacks get their own slower group; Alpaca keeps its pace', () => {
  const us = ['AAPL', 'MSFT']
  const other = symbols(20, '.DE')
  assert.deepEqual(pollGroups([...us, ...other], 5_000, 'alpaca', true), [
    { list: us, ms: 5_000 },
    { list: other, ms: 20_000 }
  ])
  // Without the extra everything goes to Alpaca, as before.
  assert.deepEqual(pollGroups([...us, ...other], 5_000, 'alpaca', false), [{ list: [...us, ...other], ms: 5_000 }])
  assert.deepEqual(pollGroups([], 5_000, 'alpaca', true), [])
})

/** Runs `pollInTurn` on a clock of its own; `answer` says whether Yahoo answered. What was asked, and when (s). */
async function turns(t: TestContext, list: string[], seconds: number, answer: (now: number) => boolean = () => true) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  const asked: [number, string][] = []
  const stop = pollInTurn(list, async (part) => {
    asked.push([Date.now() / 1000, `${part[0]}+${part.length}`])
    return answer(Date.now() / 1000)
  })
  const run = async (s: number) => {
    for (let i = 0; i < s; i++) {
      for (let k = 0; k < 5; k++) await Promise.resolve()
      t.mock.timers.tick(1_000)
    }
  }
  await run(seconds)
  return { asked, stop, run }
}

test('a long Yahoo list is asked 100 at a time: soon after each other at first, then one value a second', async (t) => {
  const { asked, stop, run } = await turns(t, symbols(250), 300)
  assert.deepEqual(asked, [[0, 'S0+100'], [35, 'S100+100'], [70, 'S200+50'], [120, 'S0+100'], [220, 'S100+100']])
  stop()
  await run(500)
  assert.equal(asked.length, 5)
})

test('refused by Yahoo: the same portion again once its pause (30 s) is over, none is skipped', async (t) => {
  const { asked } = await turns(t, symbols(200), 110, (now) => now > 40)
  assert.deepEqual(asked, [[0, 'S0+100'], [35, 'S0+100'], [70, 'S0+100'], [105, 'S100+100']])
})

test('only a list over 100 goes in turn', () => {
  assert.equal(inTurn(symbols(100)), false)
  assert.equal(inTurn(symbols(101)), true)
})

test('name lookups: the first 30 at once, then one a second; a quiet time gives the head start back', () => {
  const wait = createPace(30, 1_000)
  const at = (now: number, n: number) => Array.from({ length: n }, () => wait(now))
  assert.deepEqual(at(0, 33), [...Array(30).fill(0), 1_000, 2_000, 3_000])
  // Asked again while the queue still runs: behind it, not beside it.
  assert.deepEqual(at(1_000, 1), [3_000])
  assert.deepEqual(at(100_000, 31), [...Array(30).fill(0), 1_000])
})
