import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dailyCandles, eventsAsOf } from './analysisData.ts'
import { withInsider } from '../shared/analysis/methods.ts'
import type { EventsResult } from '../shared/events.ts'
import { setLang } from '../shared/i18n.ts'
import { asOfDay, isGap } from '../shared/analysis/asof.ts'
import { riskSheet } from '../shared/analysis/methods.ts'
import type { Candle } from '../shared/types.ts'

const D = Date.UTC(2026, 11, 10) / 1000
const bar = (time: number): Candle => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 })

test('dailyCandles cuts to the stichtag', async () => {
  const load = { stock: async () => { throw new Error('no') }, binance: async () => [0, 1, 2, 3, 4].map((i) => bar(D + i * 86400)) }
  const d = await dailyCandles('ETHUSDT', D + 4 * 86400 + 3600, load)
  assert.ok(!isGap(d))
  assert.equal(d.candles.length, 4)
  assert.equal(d.source, 'Binance')
})

test("a stock's day counts only once its last trades are in: 20 minutes after the close by the real clock, at any cut-off", async () => {
  // New York closes at 21:00 UTC; Alpaca's free data ends 15 minutes ago, so its bar still moves after the close.
  const close = D + 21 * 3600
  const load = { stock: async () => ({ candles: [bar(D - 86400 + 14.5 * 3600), bar(D + 14.5 * 3600)], currency: 'USD', timezone: 'America/New_York', provider: 'alpaca' as const }), binance: async () => [] }
  const days = async (asOf: number, now: number) => {
    const d = await dailyCandles('AAPL', asOf, load, now)
    assert.ok(!isGap(d))
    return d.candles.length
  }
  assert.equal(await days(close + 2 * 60, close + 2 * 60), 1)
  assert.equal(await days(close + 20 * 60, close + 20 * 60), 2)
  // A replay that stands exactly on the close, days later: the day is final.
  assert.equal(await days(close, close + 5 * 86400), 2)
})

test('a refused source becomes a gap', async () => {
  const load = { stock: async () => { throw new Error('Aktienkurse sind ausgeschaltet.') }, binance: async () => [] }
  const d = await dailyCandles('SAP.DE', D, load)
  assert.ok(isGap(d))
  assert.match(d.reason, /ausgeschaltet/)
})

test('old stichtag notes missing news', () => {
  const now = D
  const out = eventsAsOf({ deals: [], filings: [], news: [], notes: [], fetchedAt: now, source: 'Finnhub' }, now - 40 * 86400, now)
  assert.equal(out.gaps.length, 1)
  assert.deepEqual(out.missing, ['news'])
})

test('source notes become gaps', () => {
  const out = eventsAsOf({ deals: [], filings: [], news: [], notes: [{ part: 'insider', state: 'error', source: 'Finnhub' }], fetchedAt: D, source: 'Finnhub' }, D, D)
  assert.equal(out.gaps.length, 1)
  assert.deepEqual(out.missing, ['insider'])
})

test('Finnhub answering with nothing is known: no gaps, nothing missing', () => {
  const out = eventsAsOf({ deals: [], filings: [], news: [], notes: [{ part: 'insider', state: 'truncated', source: 'Finnhub' }], fetchedAt: D, source: 'Finnhub' }, D, D)
  assert.deepEqual([out.gaps.length, out.missing], [0, []])
})

test('a part no source was asked for is missing, never "none"', () => {
  // BaFin answers insiders only: 8-K and news were never asked.
  const bafin = eventsAsOf({ deals: [], filings: [], news: [], notes: [], fetchedAt: D, source: 'BaFin' }, D, D)
  assert.deepEqual(bafin.missing, ['filings', 'news'])
  // Who gave the deal list goes along: BaFin's stays beside the SEC's, Finnhub's is replaced.
  assert.equal(bafin.source, 'BaFin')
  // A US share listed in Frankfurt (route "home"), no Finnhub key, and a coin: nothing was asked.
  const home = eventsAsOf({ deals: [], filings: [], news: [], notes: [{ part: 'insider', state: 'home' }], fetchedAt: D }, D, D)
  assert.deepEqual(home.missing, ['insider', 'filings', 'news'])
  assert.equal(home.source, undefined)
  const noKey = eventsAsOf({ deals: [], filings: [], news: [], notes: ['insider', 'filings', 'news'].map((part) => ({ part: part as 'news', state: 'no-key' as const })), fetchedAt: D }, D, D)
  assert.equal(noKey.missing.length, 3)
  assert.match(noKey.gaps[2].reason, /Finnhub/)
  assert.equal(eventsAsOf({ deals: [], filings: [], news: [], notes: [], fetchedAt: 0 }, D, D).missing.length, 3)
})

const FINN = { deals: [], filings: [], news: [], notes: [], fetchedAt: D, source: 'Finnhub' as const }
const ago = (days: number) => {
  setLang('de')
  try { return eventsAsOf(FINN, D - days * 86400, D) } finally { setLang('en') }
}

test('eventsAsOf: a cut-off 300 days back loses the insider window', () => {
  const out = ago(300)
  assert.ok(out.missing.includes('insider'))
  assert.ok(!out.missing.includes('filings'))
  assert.ok(out.gaps.some((g) => g.what === 'Insider' && g.reason === 'Insider-Meldungen gibt es nur für die letzten 12 Monate'))
})

test('eventsAsOf: 340 days back loses 8-K too', () => {
  const out = ago(340)
  assert.ok(out.missing.includes('filings'))
  assert.ok(out.gaps.some((g) => g.what === '8-K'))
})

test('eventsAsOf: today keeps all, a live run minutes later too', () => {
  assert.deepEqual([ago(0).gaps, ago(0).missing], [[], []])
  assert.deepEqual(eventsAsOf(FINN, D - 600, D).missing, [])
})

test('eventsAsOf: a cut-off 10 days back says news are partial, no "no headlines" note', () => {
  const out = ago(10)
  assert.deepEqual(out.missing, ['news'])
  assert.equal(out.gaps[0].reason, 'Nachrichten nur teilweise (die Quelle reicht 30 Tage zurück)')
  const START = Date.UTC(2025, 0, 1) / 1000
  const d = { symbol: 'AAPL', candles: Array.from({ length: 300 }, (_, i) => ({ time: START + i * 86400, open: 100, high: 101, low: 99, close: 100 + Math.sin(i / 9) * 10, volume: 1 })), currency: 'USD', source: 'x' }
  const gap = { what: 'r', reason: 'r' }
  const asOf = START + 299 * 86400
  const said = (ev: ReturnType<typeof ago>) => riskSheet(d, gap, gap, ev, asOf, 'de').notes.some((n) => /Keine Schlagzeilen|No headlines/.test(n))
  assert.equal(said(out), false)
  assert.equal(said(ago(0)), true)
})

test('a missing BaFin answer is always named beside the SEC: no answer, a window past its 12 months, no known ISIN', () => {
  const none = { deals: [], filings: [], news: [], fetchedAt: D }
  const cases: [EventsResult, number, string][] = [
    [{ ...none, notes: [{ part: 'insider', state: 'error', source: 'BaFin' }], source: 'BaFin' }, 0, 'Quelle hat nicht geantwortet'],
    [{ ...none, notes: [], source: 'BaFin' }, 300, 'Insider-Meldungen gibt es nur für die letzten 12 Monate'],
    // Only the note names BaFin here (src/data/events/index.ts leaves the source open).
    [{ ...none, notes: [{ part: 'insider', state: 'no-isin', source: 'BaFin' }] }, 0, 'Keine ISIN gefunden']
  ]
  const sec = { buyers: 0, sellers: 2, planOnly: 1, bought: 0, sold: 1e6, lastBuy: null, lastSell: '2026-03-02', program: false, planBuys: false, holders: false, foreign: false }
  setLang('de')
  try {
    for (const [r, days, reason] of cases) {
      const ev = eventsAsOf(r, D - days * 86400, D)
      const insider = (x: ReturnType<typeof withInsider>) => x.gaps.filter((g) => g.what.startsWith('Insider'))
      const both = withInsider(ev, sec)
      assert.deepEqual(insider(both), [{ what: 'Insider (BaFin)', reason }])
      assert.equal(both.source, undefined, 'no BaFin facts')
      assert.deepEqual(insider(withInsider(ev, { what: 'Insider', reason: 'Grund der SEC' })), [{ what: 'Insider', reason }])
    }
    // A US share in Frankfurt has no source here: the SEC's reason says more, and its figures leave no gap.
    const home = eventsAsOf({ ...none, notes: [{ part: 'insider', state: 'home' }] }, D, D)
    assert.equal(withInsider(home, { what: 'Insider', reason: 'Grund der SEC' }).gaps[0].reason, 'Grund der SEC')
    assert.ok(!withInsider(home, sec).gaps.some((g) => g.what.startsWith('Insider')))
  } finally {
    setLang('en')
  }
})

test("Finnhub's day bars are plain dates at 00:00 UTC: they get the exchange's day, not the evening before", async () => {
  const fri = Date.UTC(2026, 11, 18) / 1000
  const load = { stock: async () => ({ candles: [bar(fri - 86400), bar(fri)], currency: 'USD', timezone: 'America/New_York', provider: 'finnhub' as const }), binance: async () => [] }
  const d = await dailyCandles('AAPL', fri + 3 * 86400, load, fri + 3 * 86400)
  assert.ok(!isGap(d))
  assert.deepEqual(d.candles.map((c) => asOfDay(c.time, d.timeZone)), ['2026-12-17', '2026-12-18'])
})
