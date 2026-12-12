import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setHttp } from './http.ts'
import { dailyCandles, eventsAsOf, riskFree } from './analysisData.ts'
import { setLang } from '../shared/i18n.ts'
import { isGap } from '../shared/analysis/asof.ts'
import { riskSheet } from '../shared/analysis/methods.ts'
import type { Candle } from '../shared/types.ts'

const reply = (status: number, body: unknown, text = '') => ({ status, ok: status < 300, json: async () => body, text: async () => text, setCookies: [] })
const D = Date.UTC(2026, 11, 10) / 1000
const bar = (time: number): Candle => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 })

test('dailyCandles cuts to the stichtag', async () => {
  const load = { stock: async () => { throw new Error('no') }, binance: async () => [0, 1, 2, 3, 4].map((i) => bar(D + i * 86400)) }
  const d = await dailyCandles('ETHUSDT', D + 4 * 86400 + 3600, load)
  assert.ok(!isGap(d))
  assert.equal(d.candles.length, 4)
  assert.equal(d.source, 'Binance')
})

test('a refused source becomes a gap', async () => {
  const load = { stock: async () => { throw new Error('Aktienkurse sind ausgeschaltet.') }, binance: async () => [] }
  const d = await dailyCandles('SAP.DE', D, load)
  assert.ok(isGap(d))
  assert.match(d.reason, /ausgeschaltet/)
})

test('riskFree reads the latest non-empty value', async () => {
  let asked = ''
  setHttp(async (url) => {
    asked = url
    return reply(200, { observations: [{ date: '2026-12-10', value: '.' }, { date: '2026-12-09', value: '4.12' }] })
  })
  const r = await riskFree('k'.repeat(32), D + 3600)
  assert.deepEqual(r, { pct: 4.12, date: '2026-12-09' })
  assert.match(asked, /series_id=DTB3/)
  assert.match(asked, /observation_end=2026-12-10/)
})

test('riskFree without key is a gap', async () => {
  assert.ok(isGap(await riskFree('', D)))
})

test('riskFree hides the key in errors', async () => {
  const key = 'abcdef0123456789abcdef0123456789'
  setHttp(async () => reply(400, { error_message: `Bad api_key ${key}` }))
  const r = await riskFree(key, D)
  assert.ok(isGap(r))
  assert.ok(!r.reason.includes(key))
  assert.match(r.reason, /\*\*\*/)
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
  // A US share listed in Frankfurt (route "home"), no Finnhub key, and a coin: nothing was asked.
  const home = eventsAsOf({ deals: [], filings: [], news: [], notes: [{ part: 'insider', state: 'home' }], fetchedAt: D }, D, D)
  assert.deepEqual(home.missing, ['insider', 'filings', 'news'])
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
