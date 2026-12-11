import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang, setLang } from '../i18n.ts'
import type { Daily, Gap } from './asof.ts'
import { sheetBlock } from './facts.ts'
import { compareSheet, riskSheet, technicalSheet, toPriceSeries } from './methods.ts'
import type { InsiderDeal } from '../events.ts'

const START = Date.UTC(2025, 0, 1) / 1000
const daily = (symbol: string, closes: number[], volume = 100): Daily => ({
  symbol,
  candles: closes.map((close, i) => ({ time: START + i * 86400, open: close, high: close * 1.01, low: close * 0.99, close, volume })),
  currency: 'USDT',
  source: 'Binance'
})
const wave = (n: number, k = 1) => Array.from({ length: n }, (_, i) => 100 + 10 * Math.sin(i / 9) * k + i * 0.05)
const asOf = START + 400 * 86400
const noEvents = { deals: [], filings: [], news: [], gaps: [] }
const noRate: Gap = { what: 'rate', reason: 'no key' }
const finite = (block: string) => !/NaN|Infinity/.test(block)

test('toPriceSeries dates the closes and knows crypto runs all year', () => {
  const s = toPriceSeries(daily('ETHUSDT', [1, 2, 3]), 2)
  assert.deepEqual(s.dates, ['2025-01-02', '2025-01-03'])
  assert.deepEqual(s.values, [2, 3])
  assert.equal(s.perYear, 365)
})

test('technical on 80 bars gives a SMA 200 gap and no NaN', () => {
  const s = technicalSheet(daily('ETHUSDT', wave(80)), asOf, 'en')
  assert.ok(s.gaps.some((g) => g.what.includes('200')))
  assert.ok(s.facts.every((f) => Number.isFinite(f.value)))
  assert.ok(finite(sheetBlock(s)))
})

test('technical on 300 bars has an RSI between 0 and 100', () => {
  const s = technicalSheet(daily('ETHUSDT', wave(300)), asOf, 'en')
  const r = s.facts.find((f) => f.label.startsWith('RSI'))
  assert.ok(r && r.value >= 0 && r.value <= 100)
})

test('flat prices give gaps, not Infinity', () => {
  const s = technicalSheet(daily('ETHUSDT', Array(300).fill(50), 0), asOf, 'en')
  assert.ok(finite(sheetBlock(s)))
  assert.ok(s.facts.every((f) => Number.isFinite(f.value)))
  assert.ok(s.gaps.length > 0)
})

test('under 30 bars there is only a gap', () => {
  const s = technicalSheet(daily('ETHUSDT', wave(20)), asOf, 'en')
  assert.equal(s.facts.length, 0)
  assert.equal(s.gaps.length, 1)
})

test('risk without benchmark and rate notes it', () => {
  const s = riskSheet(daily('ETHUSDT', wave(400)), { what: 'Index', reason: 'none' }, noRate, noEvents, asOf, 'en')
  assert.ok(s.gaps.some((g) => g.what === 'Index'))
  assert.ok(s.gaps.some((g) => g.what === 'rate'))
  assert.ok(finite(sheetBlock(s)))
})

test('risk drawdown reaches the fact text', () => {
  const before = getLang()
  try {
    setLang('de')
    const closes = [...Array(30).fill(100), 110, 99]
    const s = riskSheet(daily('ETHUSDT', closes), noRate, noRate, noEvents, asOf, 'de')
    const dd = s.facts.find((f) => f.value === -10)
    assert.equal(dd?.text, '-10,00 %')
  } finally {
    setLang(before)
  }
})

test('risk counts insider deals of the last 90 days before the stichtag', () => {
  const deal = (published: string, side: 'buy' | 'sell'): InsiderDeal => ({ source: 'BaFin', person: 'A', side, date: published, published })
  const cut = START + 200 * 86400 // 2025-07-20
  const ev = { ...noEvents, deals: [deal('2025-07-01', 'buy'), deal('2025-06-01', 'buy'), deal('2025-03-01', 'buy')] }
  const s = riskSheet(daily('SAP.DE', wave(201)), noRate, noRate, ev, cut, 'en')
  assert.equal(s.facts.find((f) => f.unit === 'count' && f.value === 2)?.unit, 'count')
})

test('missing insider data gives a gap, never a count of 0', () => {
  const gap = { what: 'Insider dealings', reason: 'No Finnhub key' }
  const s = riskSheet(daily('AAPL', wave(300)), noRate, noRate, { ...noEvents, gaps: [gap], missing: ['insider'] }, asOf, 'en')
  assert.equal(s.facts.filter((f) => f.unit === 'count').length, 0)
  assert.ok(s.gaps.includes(gap))
})

test('less than a year of prices is labelled with its start, not as a year', () => {
  const t = technicalSheet(daily('ETHUSDT', wave(80)), asOf, 'en')
  const r = riskSheet(daily('ETHUSDT', wave(80)), noRate, noRate, noEvents, asOf, 'en')
  for (const s of [t, r]) {
    const block = sheetBlock(s)
    assert.doesNotMatch(block, /52-week|1 year|in the year/i)
    assert.match(block, /since 2025-01-0[12]/)
  }
})

test('a benchmark gives beta and correlation', () => {
  const s = riskSheet(daily('ETHUSDT', wave(400)), daily('BTCUSDT', wave(400, 2)), noRate, noEvents, asOf, 'en')
  assert.ok(s.facts.some((f) => f.label.toLowerCase().includes('beta')))
})

test('compare needs two usable values', () => {
  const s = compareSheet([daily('ETHUSDT', wave(300)), { what: 'Prices SOLUSDT', reason: 'none' }], noRate, asOf, 'en')
  assert.equal(s.facts.length, 0)
  assert.ok(s.gaps.length >= 2)
})

test('compare of two values has returns and their correlation', () => {
  const s = compareSheet([daily('ETHUSDT', wave(400)), daily('SOLUSDT', wave(400, -1))], noRate, asOf, 'en')
  assert.ok(s.facts.some((f) => f.label.includes('ETHUSDT')))
  assert.ok(s.facts.some((f) => f.label.includes('ETHUSDT') && f.label.includes('SOLUSDT')))
  assert.ok(finite(sheetBlock(s)))
})

test('VaR and expected shortfall are losses whose sign the check ignores', () => {
  const s = riskSheet(daily('ETHUSDT', wave(400)), noRate, noRate, noEvents, asOf, 'en')
  const losses = s.facts.filter((f) => /value at risk|expected shortfall/i.test(f.label))
  assert.equal(losses.length, 2)
  assert.ok(losses.every((f) => f.signless))
})

test('a price without movement gives no RSI of 100', () => {
  const s = technicalSheet(daily('ETHUSDT', Array(300).fill(100)), asOf, 'en')
  assert.equal(s.facts.some((f) => f.label === 'RSI 14'), false)
  assert.ok(s.gaps.some((g) => g.what === 'RSI 14'))
})

test('no headlines is said, unless the news are missing', () => {
  const said = riskSheet(daily('AAPL', wave(300)), noRate, noRate, noEvents, asOf, 'de')
  assert.ok(said.notes.some((n) => /Keine Schlagzeilen|No headlines/i.test(n)))
  const missing = riskSheet(daily('AAPL', wave(300)), noRate, noRate, { ...noEvents, missing: ['news'] }, asOf, 'de')
  assert.equal(missing.notes.some((n) => /Keine Schlagzeilen|No headlines/i.test(n)), false)
})

test('a computing error reads in German in a German sheet', () => {
  const prev = getLang()
  setLang('de')
  const s = riskSheet(daily('ETHUSDT', [100]), noRate, noRate, noEvents, asOf, 'de')
  setLang(prev)
  assert.ok(s.gaps.length > 0)
  assert.doesNotMatch(s.gaps.map((g) => g.reason).join(' '), /returns need|closes/)
})

test('a trading halt after movement keeps its RSI', () => {
  const s = technicalSheet(daily('ETHUSDT', [...wave(280), ...Array(20).fill(105)]), asOf, 'en')
  assert.ok(s.facts.some((f) => f.label === 'RSI 14'))
})
