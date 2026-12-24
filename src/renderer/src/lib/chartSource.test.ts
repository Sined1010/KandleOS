import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeTick } from '../../../shared/candles.ts'
import { joins, pageUse, tickTime, wantsAlpaca } from './chartSource.ts'

const NY = 'America/New_York'
// New York is UTC-5 in November 2026.
const et = (day: number, h: number, m = 0, s = 0) => Date.UTC(2026, 10, day, h + 5, m, s) / 1000

test('pageUse never puts candles of Alpaca and Yahoo into one chart', () => {
  const now = { stale: false, whole: false }
  assert.equal(pageUse('alpaca', 'alpaca', now), 'merge')
  assert.equal(pageUse('yahoo', 'yahoo', now), 'merge')
  assert.equal(pageUse('yahoo', 'alpaca', now), 'swap')
  assert.equal(pageUse('alpaca', 'yahoo', now), 'drop')
  assert.equal(pageUse('binance', 'binance', now), 'merge')
  // Yahoo as the chosen source: Finnhub candles fall back to Yahoo's, as before.
  assert.equal(pageUse('finnhub', 'yahoo', now), 'merge')
})

test('pageUse drops an answer asked for before the chart was swapped: it would turn it back or mix it', () => {
  for (const page of ['yahoo', 'alpaca'] as const) assert.equal(pageUse('alpaca', page, { stale: true, whole: false }), 'drop')
})

test('pageUse: a chart that wants all its candles again takes only Alpaca\'s', () => {
  assert.equal(pageUse('alpaca', 'alpaca', { stale: false, whole: true }), 'swap')
  assert.equal(pageUse('alpaca', 'yahoo', { stale: false, whole: true }), 'drop')
  assert.equal(pageUse('yahoo', 'yahoo', { stale: false, whole: true }), 'drop')
})

test('wantsAlpaca: Yahoo candles of a value of Alpaca\'s, once Yahoo no longer stands in', () => {
  const chart = { route: 'alpaca', shown: 'yahoo', standIn: false, missed: false, seconds: 300 } as const
  assert.equal(wantsAlpaca(chart), true)
  assert.equal(wantsAlpaca({ ...chart, standIn: true }), false)
  assert.equal(wantsAlpaca({ ...chart, route: 'yahoo' }), false)
  assert.equal(wantsAlpaca({ ...chart, shown: 'alpaca' }), false)
})

test('wantsAlpaca: day and longer charts kept through an outage load again', () => {
  const chart = { route: 'alpaca', shown: 'alpaca', standIn: false, missed: true, seconds: 86400 } as const
  assert.equal(wantsAlpaca(chart), true)
  assert.equal(wantsAlpaca({ ...chart, seconds: 300 }), false)
  assert.equal(wantsAlpaca({ ...chart, standIn: true }), false)
})

test('tickTime puts a closing price into the session, so no candle without volume opens at 16:00', () => {
  assert.equal(tickTime('AAPL', NY, et(24, 15, 59, 30)), et(24, 15, 59, 30))
  assert.equal(tickTime('AAPL', NY, et(24, 16, 0, 1)), et(24, 15, 59, 59))
  // Saturday: Friday the 20th.
  assert.equal(tickTime('AAPL', NY, et(21, 12)), et(20, 15, 59, 59))
  const last = { time: et(24, 15, 59), open: 229, high: 229, low: 229, close: 229, volume: 5 }
  assert.deepEqual(mergeTick(last, 230, tickTime('AAPL', NY, et(24, 16, 0, 1)), 60, 0, NY), { ...last, high: 230, close: 230 })
})

test('joins: a page of day bars goes into the chart only from the same source at the same prices', () => {
  const day = (d: number, close: number) => ({ time: et(d, 9, 30), open: close, high: close, low: close, close, volume: 1 })
  const slot = (time: number) => Math.floor(time / 86400)
  const shown = [day(16, 990), day(17, 1000), day(18, 1010)]
  assert.equal(joins(shown, [day(17, 1000), day(18, 1012)], slot), true)
  // A 10:1 split: the older bars of the chart would stay at ten times the price.
  assert.equal(joins(shown, [day(17, 100), day(18, 101.2)], slot), false)
})
