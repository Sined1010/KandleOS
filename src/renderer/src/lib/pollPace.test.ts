import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createBatch, createQueue, createTurn, inTurn, pollGroups } from './pollPace.ts'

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

/** Lets the clock run in steps of a second. */
async function run(t: TestContext, seconds: number) {
  for (let i = 0; i < seconds; i++) {
    for (let k = 0; k < 5; k++) await Promise.resolve()
    t.mock.timers.tick(1_000)
  }
}
const start = (t: TestContext) => t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 })
/** A turn whose requests are noted as [second, first value + how many]; `answer` says whether Yahoo answered. */
function noted(answer: (s: number) => boolean = () => true, refusedAt0: string[] = []) {
  const asked: [number, string][] = []
  const turn = createTurn()
  const now = () => (Date.now() - 1e12) / 1000
  const all: string[][] = []
  const ask = async (part: string[]) => {
    asked.push([now(), `${part[0]}+${part.length}`])
    all.push(part)
    return answer(now()) ? (now() ? [] : refusedAt0) : part
  }
  return { asked, all, poll: (list: string[], first: string[] = []) => turn(list, () => first, ask) }
}

test('a long Yahoo list is asked 100 at a time: soon after each other at first, then one value a second', async (t) => {
  start(t)
  const { asked, poll } = noted()
  const stop = poll(symbols(250))
  await run(t, 300)
  // The third portion is filled up with the values waiting longest.
  assert.deepEqual(asked, [[0, 'S0+100'], [35, 'S100+100'], [70, 'S200+100'], [170, 'S50+100'], [270, 'S150+100']])
  stop()
  await run(t, 500)
  assert.equal(asked.length, 5)
})

test('refused by Yahoo: the same portion again once its pause (30 s) is over, none is skipped', async (t) => {
  start(t)
  const { asked, poll } = noted((s) => s > 40)
  poll(symbols(200))
  await run(t, 110)
  assert.deepEqual(asked, [[0, 'S0+100'], [35, 'S0+100'], [70, 'S0+100'], [105, 'S100+100']])
})

test('a changed list goes on where the old one was: the new value first, no full portion again at once', async (t) => {
  start(t)
  const { asked, poll } = noted()
  let stop = poll(symbols(300))
  await run(t, 7)
  stop()
  stop = poll(['NEW', ...symbols(300)])
  await run(t, 36)
  // 7 s after the last portion there is room for 20 values.
  assert.deepEqual(asked, [[0, 'S0+100'], [7, 'NEW+20'], [42, 'S119+100']])
  stop()
  // A clock set back must not hold anything up.
  t.mock.timers.setTime(1e12 - 3_600_000)
  poll(symbols(300))
  await run(t, 1)
  assert.equal(asked.length, 4)
})

test('only a list over 100 goes in turn', () => {
  assert.equal(inTurn(symbols(100)), false)
  assert.equal(inTurn(symbols(101)), true)
})

test('name lookups: the first 30 at once, then one a second; what comes later or is opened goes first', async (t) => {
  start(t)
  const got: string[] = []
  const names = createQueue((s) => got.push(s), 30, 1_000)
  names.add(symbols(100))
  assert.equal(got.length, 30)
  await run(t, 1)
  names.add(['NEW'])
  names.hurry('S90')
  names.hurry('S5')
  await run(t, 3)
  assert.deepEqual(got.slice(30), ['S30', 'S90', 'NEW', 'S31'])
  // A quiet time gives the head start back.
  await run(t, 200)
  assert.equal(got.length, 101)
  names.add(symbols(31, '.X'))
  assert.equal(got.length, 131)
})

test('after a long break (the PC slept) every value is new again: old prices must not stand for minutes', async (t) => {
  start(t)
  const { asked, poll } = noted()
  poll(symbols(300))
  await run(t, 100)
  t.mock.timers.setTime(1e12 + 3 * 3_600_000)
  asked.length = 0
  await run(t, 180)
  const first = asked[0][0]
  assert.deepEqual(asked.slice(0, 3).map(([s, x]) => [s - first, x]), [[0, 'S0+100'], [35, 'S100+100'], [70, 'S200+100']])
})

test('the open chart and the alarms are in every portion, but take at most half of it', async (t) => {
  start(t)
  const { all, poll } = noted()
  const stop = poll(symbols(300), ['S7'])
  await run(t, 60)
  stop()
  poll(symbols(300), ['S7', 'S8'])
  await run(t, 1)
  assert.deepEqual(all.at(-1)!.slice(0, 3), ['S7', 'S8', 'S199'])
  const alarms = noted()
  alarms.poll(symbols(300), symbols(80))
  await run(t, 36)
  // Second portion: 50 of the 80 again, the rest are values not asked yet.
  assert.equal(alarms.all[1].filter((s) => alarms.all[0].includes(s)).length, 50)
})

test('a list changed while Yahoo is answering: what it asked for counts', async (t) => {
  start(t)
  const { all, poll } = noted()
  poll(symbols(300))()
  await run(t, 35)
  poll(symbols(300))
  await run(t, 1)
  assert.equal(all[1][0], 'S100')
})

test('values refused on their own are asked once more with the next portion, then not before their turn', async (t) => {
  start(t)
  const turn = createTurn()
  const all: string[][] = []
  turn(symbols(300), () => [], async (part) => (all.push(part), part.filter((s) => s === 'S3' || s === 'S4')))
  await run(t, 71)
  assert.deepEqual(all.map((p) => p.includes('S3')), [true, true, false])
})

test('a value waiting for its name is not queued twice', async (t) => {
  start(t)
  const got: string[] = []
  const names = createQueue((s) => got.push(s), 1, 1_000)
  names.add(['A', 'B', 'C'])
  names.add(['C', 'B'])
  await run(t, 10)
  assert.deepEqual(got, ['A', 'C', 'B'])
})

test('names are stored together: soon for the first, at most every 3 s while more come in', async (t) => {
  start(t)
  const stored: [number, string][] = []
  const add = createBatch<string>((x) => stored.push([Date.now() - 1e12, Object.keys(x).join()]), 250, 3_000)
  add('A', 'Apple')
  add('B', 'Boeing')
  t.mock.timers.tick(250)
  add('C', 'Citi')
  t.mock.timers.tick(1_000)
  add('D', 'Dell')
  t.mock.timers.tick(2_000)
  assert.deepEqual(stored, [[250, 'A,B'], [3250, 'C,D']])
  // A clock set back must not hold a name up.
  t.mock.timers.setTime(1e12 - 3_600_000)
  add('E', 'Eaton')
  t.mock.timers.tick(3_000)
  assert.equal(stored.length, 3)
})

test('live prices are stored together too: the latest of each value, at a steady pace', (t) => {
  start(t)
  const stored: Record<string, number>[] = []
  const add = createBatch<number>((x) => stored.push(x), 500, 500)
  for (let i = 1; i <= 10; i++) {
    add('BTCUSDT', i)
    add('ETHUSDT', i * 10)
    t.mock.timers.tick(100)
  }
  assert.deepEqual(stored, [{ BTCUSDT: 5, ETHUSDT: 50 }, { BTCUSDT: 10, ETHUSDT: 100 }])
})

test('several alarms on one value take one place, not several', async (t) => {
  start(t)
  const { all, poll } = noted()
  // 30 values with a target and a stop each.
  const alarms = symbols(300).slice(200, 230).flatMap((s) => [s, s])
  poll(symbols(300), alarms)
  await run(t, 1)
  assert.equal(all[0].filter((s) => alarms.includes(s)).length, 30)
})
