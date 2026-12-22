import { registerHooks } from 'node:module'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { Quote, StockQuotes } from '../../../shared/types.ts'

// The renderer's imports leave out ".ts", which only the bundler resolves.
registerHooks({
  resolve: (name, context, next) => next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
const { watchQuotes } = await import('./marketData.ts')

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
  const watch = (list: string[], source: 'alpaca' | 'yahoo', first: () => string[] = () => [], key = '') =>
    watchQuotes(list, first, key, source, false, (q) => Object.assign(shown, q), () => {}, () => {}, () => {}, () => {})
  return { asked, shown, sent, sockets, watch }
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
