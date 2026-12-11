import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asOfDay, cutEvents, finishedDaily } from './asof.ts'
import type { Candle } from '../types.ts'
import type { InsiderDeal } from '../events.ts'

const bar = (time: number): Candle => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 })
const day = (y: number, m: number, d: number, h = 0, min = 0) => Date.UTC(y, m - 1, d, h, min) / 1000

test('drops the running crypto day', () => {
  const D = day(2026, 12, 10)
  const c = [bar(D - 2 * 86400), bar(D - 86400), bar(D)]
  assert.equal(finishedDaily(c, 'BTCUSDT', undefined, D + 12 * 3600).length, 2)
})

test("drops today's US bar while the session is open", () => {
  // Thursday 2026-12-10, New York is UTC-5: the session runs 14:30–21:00 UTC. Yahoo stamps daily bars at the open.
  const c = [bar(day(2026, 12, 9, 14, 30)), bar(day(2026, 12, 10, 14, 30))]
  assert.equal(finishedDaily(c, 'SPY', 'America/New_York', day(2026, 12, 10, 20)).length, 1)
  assert.equal(finishedDaily(c, 'SPY', 'America/New_York', day(2026, 12, 10, 21, 30)).length, 2)
})

test("a lunch break does not end today's bar (Tokyo trades 9:00–11:30 and 12:30–15:30)", () => {
  // Tokyo is UTC+9: today's bar stamped at the open, 00:00 UTC; tomorrow's open is the next stamp.
  const c = [bar(day(2026, 12, 9)), bar(day(2026, 12, 10))]
  assert.equal(finishedDaily(c, '7203.T', 'Asia/Tokyo', day(2026, 12, 10, 4)).length, 1)
  assert.equal(finishedDaily(c, '7203.T', 'Asia/Tokyo', day(2026, 12, 10, 6, 31)).length, 2)
})

test('unknown exchange hours need the whole day to be over', () => {
  const t = day(2026, 12, 10)
  assert.equal(finishedDaily([bar(t)], 'XYZ.ZZ', undefined, t + 86399).length, 0)
  assert.equal(finishedDaily([bar(t)], 'XYZ.ZZ', undefined, t + 86400).length, 1)
})

const deal = (date: string, published: string): InsiderDeal => ({ source: 'BaFin', person: 'A', side: 'buy', date, published })

test('insider deals are cut by published, never by date', () => {
  const r = { deals: [deal('2026-03-01', '2026-03-10')], filings: [], news: [] }
  assert.equal(cutEvents(r, day(2026, 3, 5, 12)).deals.length, 0)
  assert.equal(cutEvents(r, day(2026, 3, 10, 12)).deals.length, 1)
})

test('news after the cut-off is dropped', () => {
  const asOf = day(2026, 3, 5, 12)
  const n = (time: number) => ({ time, headline: 'h', source: 's', url: 'https://x' })
  const out = cutEvents({ deals: [], filings: [{ form: '8-K', date: '2026-03-06', url: 'u' }], news: [n(asOf + 1), n(asOf)] }, asOf)
  assert.equal(out.news.length, 1)
  assert.equal(out.filings.length, 0)
})

test('asOfDay is the calendar day in the zone', () => {
  assert.equal(asOfDay(day(2026, 3, 5, 3), 'America/New_York'), '2026-03-04')
  assert.equal(asOfDay(day(2026, 3, 5, 3)), '2026-03-05')
})
