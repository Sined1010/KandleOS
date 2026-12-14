import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang, setLang, t } from '../i18n.ts'
import { riskOf } from '../compute/risk.ts'
import type { Rates } from './rateCurrency.ts'
import type { Daily, Gap } from './asof.ts'
import { newSheet, sheetBlock } from './facts.ts'
import { compareSheet, dedupeNotes, fillRisk, fillTechnical, lastYear, noteOf, riskSheet, technicalSheet, toPriceSeries, yearSeries } from './methods.ts'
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

test('technical and risk fill one sheet with running ids', () => {
  const d = daily('AAPL', wave(300))
  const s = newSheet('technical', ['AAPL'], asOf, 'en')
  fillTechnical(s, d)
  const techCount = s.facts.length
  fillRisk(s, d, noRate, noRate, noEvents, asOf)
  dedupeNotes(s)
  assert.ok(s.facts.length > techCount)
  assert.deepEqual(s.facts.map((f) => f.id), s.facts.map((_, i) => i + 1))
  assert.equal(s.notes.filter((n) => n.includes('Splits') || n.includes('split')).length, 1)
  const alone = technicalSheet(d, asOf, 'en')
  assert.deepEqual(s.facts.slice(0, techCount), alone.facts)
})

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

/** Candles on the given days (YYYY-MM-DD), closes rising slowly. */
const onDays = (symbol: string, days: string[], currency = 'EUR'): Daily => ({
  symbol,
  candles: days.map((day, i) => {
    const close = 100 + i * 0.1 + Math.sin(i / 5)
    return { time: Date.parse(day + 'T16:00:00Z') / 1000, open: close, high: close * 1.01, low: close * 0.99, close, volume: 100 }
  }),
  currency,
  source: 'Yahoo'
})
const daysFrom = (from: string, to: string, weekdays: boolean): string[] => {
  const out: string[] = []
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400_000) {
    const wd = new Date(t).getUTCDay()
    if (!weekdays || (wd !== 0 && wd !== 6)) out.push(new Date(t).toISOString().slice(0, 10))
  }
  return out
}

test('a year is cut by the calendar: an exchange with more than 252 sessions still has its 1-year return', () => {
  // Every weekday: 261 sessions a year, more than the 253 closes a fixed count would keep.
  const sap = onDays('SAP.DE', daysFrom('2025-10-01', '2026-12-10', true))
  const y = lastYear(sap)
  assert.equal(y.full, true)
  assert.equal(new Date(y.candles[0].time * 1000).toISOString().slice(0, 10), '2025-12-10')
  const other = onDays('ALV.DE', daysFrom('2025-10-01', '2026-12-10', true))
  const s = compareSheet([sap, other], { what: 'Index', reason: 'none' }, Date.parse('2026-12-11') / 1000, 'de')
  assert.ok(s.facts.some((f) => f.label.startsWith('SAP.DE') && /1 (Jahr|year)/.test(f.label)))
})

test('a year across 29 February keeps all 366 days of crypto', () => {
  const btc = onDays('BTCUSDT', daysFrom('2027-01-01', '2028-03-01', false), 'USDT')
  const y = lastYear(btc)
  assert.deepEqual([y.full, y.candles.length], [true, 367])
  const leap = lastYear(onDays('BTCUSDT', daysFrom('2027-01-01', '2028-02-29', false), 'USDT'))
  assert.equal(new Date(leap.candles[0].time * 1000).toISOString().slice(0, 10), '2027-02-28')
  assert.equal(lastYear(onDays('BTCUSDT', daysFrom('2027-06-01', '2028-02-29', false), 'USDT')).full, false)
})

test('a comparison ranks returns in code and gives beta only to the index of a value’s own market', () => {
  const days = daysFrom('2025-10-01', '2026-12-10', true)
  // Every return negative: the case the model ranked wrong.
  const fall = (symbol: string, k: number, tz: string): Daily => {
    const d = onDays(symbol, days, 'USD')
    return { ...d, timeZone: tz, candles: d.candles.map((c, i) => ({ ...c, close: 200 - i * k, high: 201 - i * k, low: 199 - i * k })) }
  }
  const spy = fall('SPY', 0.1, 'America/New_York')
  const s = compareSheet([fall('AAPL', 0.3, 'America/New_York'), fall('SAP.DE', 0.1, 'Europe/Berlin'), fall('7203.T', 0.2, 'Asia/Tokyo')], spy, Date.parse('2026-12-11') / 1000, 'de')
  const month = s.notes.find((n) => /(Rendite|return).*1 (Monat|month)/i.test(n))
  assert.match(month ?? '', /SAP\.DE, 7203\.T, AAPL$/)
  assert.ok(s.facts.some((f) => /^AAPL: Beta/i.test(f.label)))
  assert.ok(!s.facts.some((f) => /^(SAP\.DE|7203\.T): Beta/i.test(f.label)))
  assert.equal(s.gaps.filter((g) => /Beta/i.test(g.what)).length, 2)
  assert.ok(s.notes.some((n) => /Tageszeiten|times of day/.test(n)))
})

test('a young listing is named in the ranking, not ranked, and its figures by their start', () => {
  const year = daysFrom('2025-10-01', '2026-12-10', true)
  const young = onDays('NEW.DE', daysFrom('2026-10-28', '2026-12-10', true))
  const s = compareSheet([onDays('SAP.DE', year), onDays('ALV.DE', year), young], { what: 'Index', reason: 'none' }, Date.parse('2026-12-11') / 1000, 'de')
  const byWord = (w: RegExp) => s.notes.find((n) => w.test(n)) ?? ''
  assert.match(byWord(/(Rendite|return).*1 (Monat|month)/i), /NEW\.DE/) // a month it has: ranked
  assert.match(byWord(/(Rendite|return).*1 (Jahr|year)/i), /(ohne vergleichbaren Wert|without a comparable value): NEW\.DE$/)
  assert.match(byWord(/(Volatilität|volatility)/i), /(ohne vergleichbaren Wert|without a comparable value): NEW\.DE$/)
  assert.match(byWord(/(Rückgang|drawdown)/i), /(ohne vergleichbaren Wert|without a comparable value): NEW\.DE$/)
  assert.ok(s.facts.some((f) => /^NEW\.DE: (Volatilität seit|volatility since) 2026-10-28/.test(f.label)))
})

test('a close outside the Bollinger band is said on the sheet', () => {
  const closes = [...wave(220), ...Array.from({ length: 5 }, (_, i) => 80 - i * 3)]
  const s = technicalSheet(daily('ETHUSDT', closes), asOf, 'de')
  assert.ok(s.notes.some((n) => /unteren Bollinger|lower Bollinger/.test(n)))
})

test('every note the copied compute part can write is translated or dropped', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../compute/risk.ts', import.meta.url), 'utf8')
  const notes = [...source.matchAll(/notes\.push\(\s*[`"]([^`"]+)[`"]/g)].map((m) => m[1].replace(/\$\{[^}]+\}/g, '12'))
  assert.equal(notes.length, 6)
  const was = getLang()
  setLang('de')
  try {
    for (const n of notes) assert.notEqual(noteOf(n), n, n)
  } finally {
    setLang(was)
  }
  assert.equal(noteOf(notes.find((n) => n.includes('alpha'))!), null)
})

test('drawdowns and volatility are ranked in code too: the smallest fall and the calmest value first', () => {
  const days = daysFrom('2025-10-01', '2026-12-10', true)
  const crash = (symbol: string, depth: number): Daily => {
    const d = onDays(symbol, days, 'USDT')
    return { ...d, candles: d.candles.map((c, i) => ({ ...c, close: i === 200 ? 100 * (1 - depth) : 100 + (i % 2) * depth * 10 })) }
  }
  const s = compareSheet([crash('BTCUSDT', 0.2), crash('ETHUSDT', 0.5), crash('SOLUSDT', 0.3)], { what: 'Index', reason: 'none' }, Date.parse('2026-12-11') / 1000, 'de')
  assert.match(s.notes.find((n) => /(Rückgang|drawdown)/i.test(n)) ?? '', /BTCUSDT, SOLUSDT, ETHUSDT$/)
  assert.match(s.notes.find((n) => /(Volatilität|volatility)/i.test(n)) ?? '', /BTCUSDT, SOLUSDT, ETHUSDT$/)
})

const eurRates = (m3: number): Rates => ({
  currency: 'EUR',
  source: 'EZB',
  now: { day: '2026-02-04', m3, y2: 2.1, y10: 2.6 },
  levels: { m3: { pct: m3, date: '2026-02-04' }, y2: { pct: 2.1, date: '2026-02-04' }, y10: { pct: 2.6, date: '2026-02-04' } },
  ago3m: null,
  ago12m: null,
  inflation: noRate,
  deposit: null
})

test("riskSheet: Sharpe uses the 3-month rate of the value's currency", () => {
  const d = { ...daily('SAP.DE', wave(400)), currency: 'EUR' }
  const s = riskSheet(d, noRate, eurRates(2.0), noEvents, asOf, 'en')
  const want = riskOf(yearSeries(d), 2.0)
  assert.ok(!('error' in want))
  assert.equal(s.facts.find((f) => f.label === 'Sharpe')?.value, want.sharpe)
  const rf = s.facts.find((f) => f.label === t('Risikofreier Zins (3 Monate, pro Jahr)'))
  assert.deepEqual([rf?.value, rf?.source, rf?.date], [2.0, 'EZB', '2026-02-04'])
  assert.ok(s.facts.some((f) => f.label === t('Zins 10 Jahre')))
  assert.ok(!s.notes.includes(t('Kennzahlen ohne risikofreien Zins')))
})

test('riskSheet: too few prices give no sheet of rates and index alone', () => {
  // 20 rising closes: no ratio can be computed, so the risk-free rate must not stand there alone either.
  const s = riskSheet(daily('ETHUSDT', Array.from({ length: 20 }, (_, i) => 100 + i)), daily('BTCUSDT', wave(400)), eurRates(2.0), noEvents, asOf, 'en')
  assert.equal(s.facts.length, 0)
  assert.ok(s.gaps.length > 0)
})

test('riskSheet: a missing rate answer is one gap, with the note; a missing 3-month value keeps its own gap', () => {
  const d = { ...daily('SAP.DE', wave(400)), currency: 'EUR' }
  const whole = riskSheet(d, noRate, { what: t('Zinslage'), reason: 'x' }, noEvents, asOf, 'en')
  assert.deepEqual(whole.gaps.filter((g) => g.what === t('Zinslage') || g.what === t('Risikofreier Zins')).map((g) => g.what), [t('Zinslage')])
  assert.ok(whole.notes.includes(t('Kennzahlen ohne risikofreien Zins')))
  const rates = eurRates(2.0)
  const noShort = riskSheet(d, noRate, { ...rates, levels: { ...rates.levels, m3: null } }, noEvents, asOf, 'en')
  assert.ok(noShort.gaps.some((g) => g.what === t('Risikofreier Zins')))
  assert.ok(noShort.notes.includes(t('Kennzahlen ohne risikofreien Zins')))
})
