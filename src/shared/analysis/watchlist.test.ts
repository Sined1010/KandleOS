import { test } from 'node:test'
import assert from 'node:assert/strict'
import { t } from '../i18n.ts'
import type { Daily, Gap } from './asof.ts'
import { CLUSTER_AT, WATCH_LEAST, WATCH_MAX, WATCH_MIN, watchlistSheet } from './watchlist.ts'
import { checkNumbers } from './numberCheck.ts'

const START = Date.UTC(2025, 0, 1) / 1000
const DAY = 86400
const daily = (symbol: string, closes: number[], from = 0): Daily => ({
  symbol,
  candles: closes.map((close, i) => ({ time: START + (from + i) * DAY, open: close, high: close * 1.01, low: close * 0.99, close, volume: 100 })),
  currency: 'USDT',
  source: 'Binance'
})
// A moving price: its own period and a little drift, so the daily returns differ between values.
const moving = (n: number, period: number, amp = 10) => Array.from({ length: n }, (_, i) => 100 + amp * Math.sin(i / period) + i * 0.05)
const asOf = START + 400 * DAY
const noIndex: Gap = { what: 'Index', reason: 'none' }
const sheetOf = (items: (Daily | Gap)[], bench: Daily | Gap = noIndex) => watchlistSheet(items, bench, asOf, 'en')
const facts = (s: ReturnType<typeof sheetOf>, re: RegExp) => s.facts.filter((f) => re.test(f.label))
const four = () => [daily('AAA', moving(300, 5)), daily('BBB', moving(300, 8)), daily('CCC', moving(300, 13)), daily('DDD', moving(300, 21))]

test('limits of a watchlist', () => {
  assert.deepEqual([WATCH_MIN, WATCH_MAX, WATCH_LEAST, CLUSTER_AT], [2, 20, 60, 0.7])
})

test('watchlist sheet: equal weights and shares', () => {
  const s = sheetOf(four())
  assert.equal(s.method, 'watchlist')
  assert.equal(facts(s, /^Number of holdings|^Anzahl Werte/)[0].value, 4)
  assert.equal(facts(s, /equal|gleich/)[0].value, 25)
  const shares = facts(s, /share of portfolio risk|Anteil am Depot-Risiko/)
  assert.equal(shares.length, 4)
  assert.ok(Math.abs(shares.reduce((a, f) => a + f.value, 0) - 100) < 0.1)
  const returns = facts(s, /: return |: Rendite /)
  assert.ok(returns.length >= 6)
  assert.deepEqual(s.facts.filter((f) => f.needsDirection), returns)
})

test('watchlist sheet says that returns in different currencies are not converted', () => {
  const NOTE = t('Kursveränderungen in der jeweiligen Börsenwährung, ohne Umrechnung')
  assert.ok(sheetOf(four().map((d, i) => ({ ...d, currency: i ? 'USD' : 'TRY' }))).notes.includes(NOTE))
  assert.ok(!sheetOf(four()).notes.includes(NOTE))
})

test('watchlist sheet: top five pairs only', () => {
  const s = sheetOf(Array.from({ length: 8 }, (_, k) => daily(`S${k}`, moving(300, 4 + k * 3 + (k % 3)))))
  const pairs = facts(s, /Correlation of daily returns/)
  assert.equal(pairs.length, 5)
  assert.deepEqual(pairs.map((f) => f.value), pairs.map((f) => f.value).sort((a, b) => b - a))
})

test('watchlist sheet: clusters by threshold', () => {
  const a = moving(300, 9)
  const b = a.map((v, i) => v * 1.02 + Math.sin(i * 7) * 0.01)
  const s = sheetOf([daily('AAA', a), daily('BBB', b), daily('CCC', moving(300, 3.3))])
  assert.ok(s.notes.includes('Cluster: AAA, BBB'), s.notes.join('\n'))
  assert.ok(!s.notes.filter((n) => n.startsWith('Clusters')).some((n) => n.includes('CCC')))
  assert.equal(facts(s, /Cluster threshold/)[0].value, 0.7)
})

test('watchlist sheet: a gap holding and a still holding', () => {
  const gap: Gap = { what: 'Prices GONE', reason: 'none' }
  const s = sheetOf([daily('AAA', moving(300, 5)), gap, daily('BBB', moving(300, 8)), daily('FLAT', Array(300).fill(50))])
  assert.ok(s.gaps.some((g) => g.what === 'Prices GONE'))
  assert.ok(!facts(s, /^FLAT: (Anteil am Depot-Risiko|share of portfolio risk)/i).length)
  assert.ok(s.gaps.some((g) => /FLAT/.test(g.what)))
  assert.ok(s.facts.every((f) => Number.isFinite(f.value)))
})

test('watchlist sheet: fewer than two usable', () => {
  const s = sheetOf([daily('AAA', moving(300, 5)), { what: 'Prices GONE', reason: 'none' }])
  assert.equal(s.facts.length, 0)
  assert.ok(s.gaps.some((g) => /at least two/i.test(g.reason)))
})

test('watchlist sheet: a very young holding is left out', () => {
  const s = sheetOf([...four().slice(0, 3), daily('YNG', moving(40, 5), 260)])
  assert.ok(s.gaps.some((g) => g.what === 'YNG' && /Too few closes for the portfolio/.test(g.reason)))
  assert.equal(facts(s, /Number of holdings/)[0].value, 3)
  assert.ok(s.notes.some((n) => n.includes('2025-01-01')))
})

test('watchlist sheet: a young holding names the window', () => {
  const s = sheetOf([...four().slice(0, 3), daily('YNG', moving(150, 5), 150)])
  assert.equal(facts(s, /Number of holdings/)[0].value, 4)
  assert.ok(s.notes.some((n) => /common trading days/.test(n) && n.includes('2025-05-31')), s.notes.join('\n'))
  assert.ok(s.notes.some((n) => /starts late because YNG/.test(n) && n.includes('2025-05-31')))
})

test('watchlist sheet: mixed markets', () => {
  const s = sheetOf([daily('BTCUSDT', moving(300, 5)), daily('AAPL', moving(300, 8))])
  assert.ok(s.notes.some((n) => /times of day/.test(n)))
  assert.ok(!facts(s, /Beta/).length)
})

test('watchlist sheet: no English weight note, a failed beta is a gap', () => {
  const s = sheetOf(four())
  assert.ok(!s.notes.some((n) => /weights given/.test(n)))
  const b = watchlistSheet(four(), daily('IDX', moving(10, 5), 290), asOf, 'en')
  assert.ok(b.gaps.some((g) => /beta to IDX/.test(g.what)), JSON.stringify(b.gaps))
  assert.ok(!b.notes.some((n) => /^no beta/.test(n)))
})

test("a value's falling return told as a gain is marked, told as a fall or with its minus it is not", () => {
  const s = sheetOf([daily('AAA', Array.from({ length: 400 }, (_, i) => 200 - i * 0.2 + Math.sin(i))), daily('BBB', moving(400, 8))])
  const f = facts(s, /^AAA: (return|Rendite) /)[0]
  assert.ok(f.value < 0)
  const n = f.text.replace(/^[-−]/, '')
  const wrong = (text: string, lang: 'en' | 'de') => checkNumbers(text, s.facts, lang).mismatched
  assert.equal(wrong(`AAA gained ${n} [${f.id}] over the year.`, 'en'), 1)
  assert.equal(wrong(`AAA fell ${n} [${f.id}] over the year.`, 'en'), 0)
  assert.equal(wrong(`AAA returned ${f.text} [${f.id}] over the year.`, 'en'), 0)
  const de = n.replace('.', ',')
  assert.equal(wrong(`AAA erzielte im Jahr ${de} [${f.id}].`, 'de'), 1)
  assert.equal(wrong(`AAA verlor im Jahr ${de} [${f.id}].`, 'de'), 0)
})

test('watchlist sheet: the year return is there when the values end on different days or miss different ones', () => {
  const year = (s: ReturnType<typeof sheetOf>) => facts(s, /^Portfolio: return 1 year/)
  // Evening in Europe: the German day is over, the American one is not.
  assert.equal(year(sheetOf([daily('AAA', moving(400, 5)), daily('BBB', moving(399, 8))])).length, 1)
  // The day one year back is a holiday of one of them.
  const holiday = daily('BBB', moving(400, 8))
  holiday.candles.splice(34, 1)
  const s = sheetOf([daily('AAA', moving(400, 5)), holiday])
  assert.equal(year(s).length, 1)
  // Each value's own figures stay those of its own year.
  assert.equal(facts(s, /^AAA: return 1 year/)[0].value, facts(sheetOf([daily('AAA', moving(400, 5)), daily('BBB', moving(400, 8))]), /^AAA: return 1 year/)[0].value)
})
