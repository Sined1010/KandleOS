import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ArchiveEntry, Settlement } from '../../../shared/archive.ts'

// The renderer's imports leave out ".ts", which only the bundler resolves.
registerHooks({
  resolve: (name, context, next) => next(/^\.\.?\//.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context)
})
// The store reads the saved state and the key as soon as it is loaded.
Object.assign(globalThis, { window: { api: { keyGet: () => '', storeGet: () => null }, addEventListener: () => {} } })
const { settleDue } = await import('./archive.ts')

const DAY = 86400
/** Settles one forecast (base 1000, median 1010) on closes of 101.2, as after a 10:1 split; `days` since its last bar. */
async function settled(split: number | null, days: number): Promise<(Settlement | 'unsettleable')[]> {
  const base = Math.floor(Date.now() / 1000 / DAY) * DAY - (days + 5) * DAY
  const times = [1, 2, 3, 4].map((d) => base + d * DAY)
  const e: ArchiveEntry = {
    id: 'x', symbol: 'NVDA', timeframe: '1D', provider: 'yahoo', extended: false, timeZone: 'UTC', createdAt: base, baseTime: base, base: 1000, times,
    steps: times.map(() => Array.from({ length: 21 }, (_, i) => 1010 * (1 + (i - 10) * 0.005))), factor: null, auto: false, appVersion: '1'
  }
  const out: (Settlement | 'unsettleable')[] = []
  Object.assign(globalThis, {
    window: {
      api: {
        stockCandles: async () => ({ candles: times.map((time) => ({ time, open: 101.2, high: 101.2, low: 101.2, close: 101.2, volume: 1 })), currency: 'USD', provider: 'yahoo' }),
        archive: { due: async () => [e], split: async () => split, settle: async (_id: string, r: Settlement | 'unsettleable') => void out.push(r) }
      }
    }
  })
  await settleDue()
  return out
}

test('a split before the settling does not count as a miss', async () => {
  const [s] = await settled(10, 2)
  assert.ok(typeof s === 'object' && s.err < 0.01, JSON.stringify(s))
})

test('splits the source does not tell: the forecast waits, and is dropped after 30 days, never scored', async () => {
  assert.deepEqual(await settled(null, 2), [])
  assert.deepEqual(await settled(null, 40), ['unsettleable'])
})

/** Settles daily forecasts of these values, in this order; `dead` gives no candles. */
async function run(symbols: [string, ('1D' | '1M')?][], dead: (symbol: string, tf: string) => boolean): Promise<{ asked: string[]; done: string[] }> {
  const base = Math.floor(Date.now() / 1000 / DAY) * DAY - 10 * DAY
  const times = [base + DAY]
  const list = symbols.map(([symbol, timeframe = '1D'], i): ArchiveEntry => ({
    id: `${symbol} ${timeframe}`, symbol, timeframe, provider: 'yahoo', extended: false, timeZone: 'UTC', createdAt: base, baseTime: base + i, base: 100, times,
    steps: times.map(() => Array.from({ length: 21 }, (_, k) => 100 + k)), factor: null, auto: false, appVersion: '1'
  }))
  const asked: string[] = []
  const done: string[] = []
  Object.assign(globalThis, {
    window: {
      api: {
        stockCandles: async (symbol: string, tf: string) => {
          asked.push(`${symbol} ${tf}`)
          if (dead(symbol, tf)) throw new Error('not found')
          return { candles: times.map((time) => ({ time, open: 101, high: 101, low: 101, close: 101, volume: 1 })), currency: 'USD', provider: 'yahoo' }
        },
        archive: { due: async () => list, split: async () => 1, settle: async (id: string) => void done.push(id) }
      }
    }
  })
  await settleDue()
  return { asked, done }
}

test('one value its source no longer has does not hold up the others; a source that is down is left alone after three', async () => {
  const gone = await run([['GONE'], ['GONE'], ['AAPL'], ['MSFT']], (s) => s === 'GONE')
  assert.deepEqual(gone, { asked: ['GONE 1D', 'AAPL 1D', 'MSFT 1D'], done: ['AAPL 1D', 'MSFT 1D'] })
  const offline = await run([['A'], ['B'], ['C'], ['D'], ['E']], () => true)
  assert.deepEqual(offline.asked, ['A 1D', 'B 1D', 'C 1D'])
})
