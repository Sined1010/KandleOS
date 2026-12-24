import { registerHooks } from 'node:module'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { Quote, StockQuotes } from '../../../shared/types.ts'

// The renderer's imports leave out ".ts", which only the bundler resolves.
registerHooks({
  resolve: (name, context, next) => next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const { feedAway, watchQuotes } = await import('./marketData.ts')

const NOW = Date.parse('2026-12-22T22:00:00Z') // after the close in New York
const tick = async (t: TestContext, seconds: number) => {
  for (let i = 0; i < seconds; i++) {
    for (let k = 0; k < 10; k++) await Promise.resolve()
    t.mock.timers.tick(1_000)
  }
  for (let k = 0; k < 10; k++) await Promise.resolve()
}

/** The feed with made-up sources: what was asked for, the prices on screen, the trades socket. */
function feed(t: TestContext, answer: (list: string[]) => Promise<Partial<StockQuotes>>) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: NOW })
  const asked: string[][] = []
  const shown: Record<string, Quote> = {}
  const sent: string[] = []
  const sockets: { onopen?: () => void; onmessage?: (e: { data: string }) => void }[] = []
  Object.assign(globalThis, {
    window: { api: { finnhubCheck: async () => null, stockQuotes: async (list: string[]) => (asked.push(list), { quotes: {}, error: null, ...(await answer(list)) }) } },
    WebSocket: class {
      static OPEN = 1
      readyState = 1
      constructor() {
        sockets.push(this as object)
      }
      send(m: string) {
        sent.push(JSON.parse(m).symbol)
      }
      close() {}
    }
  })
  const errors: (string | null)[] = []
  const watch = (list: string[], source: 'alpaca' | 'yahoo', first: () => string[] = () => [], key = '') =>
    watchQuotes(list, first, key, source, false, (q) => Object.assign(shown, q), () => {}, (e) => errors.push(e), () => {}, () => {})
  // A change of the source: nothing asked for in the test before counts.
  watchQuotes([], () => [], '', null, false, () => {}, () => {}, () => {}, () => {}, () => {})()
  return { asked, shown, sent, sockets, errors, watch }
}
const quote = (price: number, time: number, ext?: number): Quote => ({ price, changePct: 0, time, prevClose: 100, ...(ext && { ext: { phase: 'post', price: ext, changePct: 0, time: NOW / 1000 + 60 } }) })
const many = (n: number) => Array.from({ length: n }, (_, i) => 'A' + String(i).padStart(3, '0'))

test('the open chart and the alarms lead the list, for every source: a stand-in and the trades stream take the first ones', async (t) => {
  const { asked, sent, sockets, watch } = feed(t, async () => ({}))
  const stop = watch([...many(80), 'TSLA'], 'alpaca', () => ['TSLA', 'NOT-WATCHED'], 'key')
  await tick(t, 1)
  assert.deepEqual([asked[0][0], asked[0].length], ['TSLA', 81])
  sockets[0].onopen!()
  assert.equal(sent[0], 'TSLA')
  stop()
})

test('a long Yahoo list: a chart opened later is in every portion from then on', async (t) => {
  const { asked, watch } = feed(t, async () => ({}))
  let open = 'A000'
  const stop = watch(many(500), 'yahoo', () => [open])
  await tick(t, 40)
  open = 'A499'
  await tick(t, 71)
  assert.deepEqual(asked.map((p) => [p[0], p.length]), [['A000', 100], ['A000', 100], ['A499', 100], ['A499', 100]])
  stop()
})

test('an answer that comes after a change of the list fills gaps, but never replaces a newer price', async (t) => {
  const answers: ((q: Partial<StockQuotes>) => void)[] = []
  const { shown, watch } = feed(t, () => new Promise((done) => answers.push(done)))
  watch(['LATEA', 'LATEB'], 'alpaca')()
  const stop = watch(['LATEA', 'LATEB', 'LATEC'], 'alpaca')
  answers[1]({ quotes: { LATEA: quote(105, NOW / 1000) } })
  await tick(t, 0)
  answers[0]({ quotes: { LATEA: quote(100, NOW / 1000 - 5), LATEB: quote(50, NOW / 1000 - 5) } })
  await tick(t, 0)
  assert.deepEqual([shown.LATEA.price, shown.LATEB.price], [105, 50])
  stop()
})

test('after the close a polled price newer than the last trade is shown', async (t) => {
  let price = 201
  const { shown, sockets, watch } = feed(t, async () => ({ quotes: { NVDA: quote(200, NOW / 1000 - 60_000, price) } }))
  const stop = watch(['NVDA'], 'alpaca', () => [], 'key')
  await tick(t, 1)
  sockets[0].onmessage!({ data: JSON.stringify({ type: 'trade', data: [{ s: 'NVDA', p: 202, t: NOW + 1_000 }] }) })
  assert.equal(shown.NVDA.ext?.price, 202)
  price = 210
  await tick(t, 61)
  assert.equal(shown.NVDA.ext?.price, 210)
  stop()
})

// The phone app in the background: Android cuts the network there, or freezes the app with a request under way.
const OFFLINE = { error: 'No internet connection' }

for (const [name, size] of [['a short list', 3], ['a long list, asked in portions', 150]] as const)
  test(`back in the app, ${name}: a poll that failed in the background is no price error, and is asked again at once`, async (t) => {
    let offline = false
    const { asked, shown, errors, watch } = feed(t, async (list) => (offline ? OFFLINE : { quotes: { [list[0]]: quote(asked.length, NOW / 1000) } }))
    const stop = watch(many(size), 'yahoo')
    await tick(t, 1)
    feedAway(true)
    offline = true
    await tick(t, 80)
    offline = false
    const before = asked.length
    assert.ok(before >= 3, 'it kept asking in the background')
    feedAway(false)
    await tick(t, 0)
    assert.deepEqual([asked.length, shown[asked.at(-1)![0]].price], [before + 1, before + 1])
    assert.ok(errors.every((e) => e === null))
    stop()
  })

test('a request cut off by leaving the app that fails only after the return is asked again at once too', async (t) => {
  const answers: ((q: Partial<StockQuotes>) => void)[] = []
  const { asked, errors, watch } = feed(t, () => new Promise((done) => answers.push(done)))
  const stop = watch(many(3), 'yahoo')
  feedAway(true)
  feedAway(false)
  answers[0](OFFLINE)
  await tick(t, 0)
  assert.deepEqual([asked.length, errors], [2, []])
  // That one ran with the app in front: its failure counts.
  answers[1](OFFLINE)
  await tick(t, 0)
  assert.deepEqual([asked.length, errors], [2, [OFFLINE.error]])
  stop()
})

test('leaving and returning without a failure asks nothing extra, and a list given up meanwhile is not asked again', async (t) => {
  let offline = false
  const { asked, watch } = feed(t, async () => (offline ? OFFLINE : {}))
  const stop = watch(many(3), 'yahoo')
  await tick(t, 1)
  feedAway(true)
  offline = true
  await tick(t, 15)
  offline = false
  await tick(t, 15)
  feedAway(false)
  await tick(t, 0)
  assert.equal(asked.length, 3)
  feedAway(true)
  offline = true
  await tick(t, 15)
  stop()
  feedAway(false)
  await tick(t, 0)
  assert.equal(asked.length, 4)
})

test('a poll started in the background that fails only after the return is no price error either', async (t) => {
  const answers: ((q: Partial<StockQuotes>) => void)[] = []
  const { asked, errors, watch } = feed(t, () => new Promise((done) => answers.push(done)))
  const stop = watch(many(3), 'yahoo')
  answers[0]({})
  feedAway(true)
  await tick(t, 15)
  feedAway(false)
  answers[1](OFFLINE)
  await tick(t, 0)
  assert.deepEqual([asked.length, errors], [3, [null]])
  // The list changed: nobody waits for the old one's prices.
  feedAway(true)
  stop()
  feedAway(false)
  answers[2](OFFLINE)
  await tick(t, 0)
  assert.equal(asked.length, 3)
})

test('back in the app every group that failed is asked again, the same list only once', async (t) => {
  let offline = true
  const { asked, watch } = feed(t, async () => (offline ? OFFLINE : {}))
  feedAway(true)
  let stop = watch(many(100), 'yahoo')
  await tick(t, 101)
  let before = asked.length
  assert.equal(before, 2, 'the first poll and the one of the group')
  feedAway(false)
  await tick(t, 0)
  assert.equal(asked.length, before + 1)
  stop()

  offline = false
  stop = watch(['AAPL', 'SAP.DE'], 'yahoo', () => [], 'key')
  await tick(t, 1)
  feedAway(true)
  offline = true
  await tick(t, 61)
  before = asked.length
  feedAway(false)
  await tick(t, 0)
  assert.deepEqual(asked.slice(before).sort(), [['AAPL'], ['SAP.DE']])
  stop()
})

test('the first trades after the open are measured against yesterday\'s close, not the one before', async (t) => {
  // Polled before the open: yesterday's close 110, the day before 100.
  const { shown, sockets, watch } = feed(t, async () => ({ quotes: { NVDA: { ...quote(110, Date.parse('2026-12-22T21:00:00Z') / 1000), timezone: 'America/New_York' } } }))
  const stop = watch(['NVDA'], 'alpaca', () => [], 'key')
  await tick(t, 1)
  const trade = (p: number, at: string) => sockets[0].onmessage!({ data: JSON.stringify({ type: 'trade', data: [{ s: 'NVDA', p, t: Date.parse(at) }] }) })
  trade(111, '2026-12-23T14:30:05Z')
  assert.deepEqual([shown.NVDA.changePct.toFixed(2), shown.NVDA.prevClose], ['0.91', 110])
  // The same day's quote: its own previous close.
  trade(111, '2026-12-22T20:59:00Z')
  assert.equal(shown.NVDA.changePct.toFixed(2), '11.00')
  stop()
})

test('up to 100 Yahoo values: a changed list asks at once only for what is new, failed or due', async (t) => {
  let down = false
  const { asked, watch } = feed(t, async () => (down ? OFFLINE : {}))
  const list = many(90)
  let stop = watch(list, 'yahoo')
  for (let i = 0; i < 5; i++) {
    await tick(t, 3)
    stop()
    stop = watch([...list, 'NEW' + i], 'yahoo')
  }
  await tick(t, 1)
  assert.deepEqual(asked.map((l) => l.length), [90, 1, 1, 1, 1, 1])
  // The rest comes when it was due, not a whole round after the last change.
  await tick(t, 80)
  assert.deepEqual(asked.slice(6).map((l) => l.length), [91])
  // Left alone past its pace while the list keeps changing, or refused by the source: asked with the next change.
  down = true
  await tick(t, 91)
  down = false
  stop()
  const before = asked.length
  stop = watch(list, 'yahoo')
  assert.deepEqual(asked.slice(before).map((l) => l.length), [90])
  stop()
})

test('a poll that fails after the list changed is asked again at once, and its error shows', async (t) => {
  let down = true
  const { asked, errors, watch } = feed(t, async (list) => (list.length > 1 && asked.length === 1 ? (await new Promise((ok) => setTimeout(ok, 5_000)), OFFLINE) : down ? OFFLINE : {}))
  const list = many(90)
  let stop = watch(list, 'yahoo')
  await tick(t, 2)
  stop()
  stop = watch(list.slice(1), 'yahoo')
  await tick(t, 5)
  // Once, not in a loop.
  assert.deepEqual(asked.map((l) => l.length), [90, 89])
  assert.ok(errors.at(-1))
  down = false
  // The list was given up: nobody is asked for.
  stop()
  const before = asked.length
  await tick(t, 200)
  assert.equal(asked.length, before)
})

test('a US share class goes to Finnhub with a dot, and its trades come back to the name in the list', async (t) => {
  const { shown, sent, sockets, watch } = feed(t, async () => ({ quotes: { 'BRK-B': quote(480, NOW / 1000 - 60_000) } }))
  const stop = watch(['BRK-B'], 'yahoo', () => [], 'key')
  await tick(t, 1)
  sockets[0].onopen!()
  assert.deepEqual(sent, ['BRK.B'])
  sockets[0].onmessage!({ data: JSON.stringify({ type: 'trade', data: [{ s: 'BRK.B', p: 482, t: NOW + 1_000 }] }) })
  assert.equal(shown['BRK-B'].ext?.price, 482)
  stop()
})
