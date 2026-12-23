import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang, setLang } from '../i18n.ts'
import type { Daily, Gap } from './asof.ts'
import { newSheet } from './facts.ts'
import { ALLOWED, checkNumbers } from './numberCheck.ts'
import { fillMarket, fillRates, shortRate } from './rates.ts'
import { rateCurrency, type Curve, type Rates } from './rateCurrency.ts'

setLang('de')
const curve = (day: string, m3: number | null, y2: number | null, y10: number | null): Curve => ({ day, m3, y2, y10 })
const point = (c: Curve, k: 'm3' | 'y2' | 'y10') => (c[k] === null ? null : { pct: c[k], date: c.day })
/** The levels follow `now` unless the test sets them. */
const usd = (over: Partial<Rates> = {}): Rates => {
  const now = over.now ?? curve('2026-06-05', 5.46, 4.77, 4.33)
  return {
    currency: 'USD',
    source: 'US Treasury',
    now,
    levels: { m3: point(now, 'm3'), y2: point(now, 'y2'), y10: point(now, 'y10') },
    ago3m: curve('2026-03-05', 5.3, 4.5, 3.9),
    ago12m: curve('2025-06-05', 5.1, 4.2, 3.7),
    inflation: { pct: 2.3, date: '2026-06-05', kind: 'expected', source: 'US Treasury' },
    deposit: null,
    ...over
  }
}
const sheet = () => newSheet('risk', ['AAPL'], 0, 'de')
const fact = (s: ReturnType<typeof sheet>, label: string) => s.facts.find((f) => f.label === label)

test('rateCurrency picks the currency of the value, never the US rate for others', () => {
  const cases: [string, string | undefined, 'USD' | 'EUR' | null][] = [
    ['AAPL', 'USD', 'USD'], ['AAPL', '', 'USD'], ['AAPL', undefined, 'USD'], ['SAP.DE', 'EUR', 'EUR'], ['ASML.AS', '', 'EUR'],
    ['BTCUSDT', 'USDT', 'USD'], ['BTCEUR', '', 'EUR'], ['BTCFDUSD', '', 'USD'], ['NESN.SW', 'CHF', null], ['VOD.L', 'GBp', null], ['7203.T', '', null]
  ]
  for (const [sym, cur, want] of cases) assert.equal(rateCurrency(sym, cur), want, `${sym} ${cur}`)
})

test('fillRates writes levels, changes and expected inflation with source and date', () => {
  const s = sheet()
  assert.equal(fillRates(s, usd()), true)
  assert.deepEqual(['Zins 3 Monate', 'Zins 2 Jahre', 'Zins 10 Jahre'].map((l) => fact(s, l)?.value), [5.46, 4.77, 4.33])
  const ch = fact(s, 'Zins 10 Jahre, Veränderung 12 Monate (Prozentpunkte)')!
  assert.equal(ch.value, 0.63)
  assert.equal(ch.unit, 'ratio')
  assert.equal(ch.text, '0,63')
  assert.equal(ch.source, 'US Treasury')
  assert.equal(ch.date, '2026-06-05')
  assert.equal(fact(s, 'Inflationserwartung 10 Jahre (Markt)')?.value, 2.3)
})

test('fillRates: inverted curve gets the fixed sentence, a normal one none', () => {
  const inv = sheet()
  fillRates(inv, usd())
  assert.ok(inv.notes.includes('Kurzfristige Zinsen liegen über langfristigen (inverse Zinskurve)'))
  const normal = sheet()
  fillRates(normal, usd({ now: curve('2026-06-05', 3, 3.5, 4) }))
  assert.equal(normal.notes.length, 0)
})

test('fillRates: EUR reported inflation carries the correction note; missing 12-month mark is a gap', () => {
  const s = sheet()
  const eur = usd({
    currency: 'EUR',
    source: 'EZB',
    ago12m: null,
    inflation: { pct: 2.1, date: '2026-10', kind: 'reported', source: 'EZB' },
    deposit: { pct: 2, date: '2026-12-10' }
  })
  assert.equal(fillRates(s, eur), true)
  assert.equal(fact(s, 'Inflation Euroraum (gegenüber Vorjahr)')?.date, '2026-10')
  assert.equal(fact(s, 'EZB-Einlagesatz')?.value, 2)
  assert.ok(s.notes.some((n) => n.startsWith('Inflation: heutiger Stand')))
  assert.ok(fact(s, 'Zins 2 Jahre, Veränderung 3 Monate (Prozentpunkte)'))
  assert.equal(fact(s, 'Zins 10 Jahre, Veränderung 12 Monate (Prozentpunkte)'), undefined)
  assert.deepEqual(s.gaps.map((g) => g.what).sort(), ['Zins 10 Jahre, Veränderung 12 Monate (Prozentpunkte)', 'Zins 2 Jahre, Veränderung 12 Monate (Prozentpunkte)'])
})

test('fillRates: a gap goes to the gaps and returns false', () => {
  const s = sheet()
  const gap: Gap = { what: 'Zinslage', reason: 'x' }
  assert.equal(fillRates(s, gap), false)
  assert.deepEqual(s.gaps, [gap])
  assert.equal(s.facts.length, 0)
})

test('shortRate takes the 3-month rate with its day; no 3-month value is a gap', () => {
  assert.deepEqual(shortRate(usd()), { pct: 5.46, date: '2026-06-05', source: 'US Treasury' })
  assert.deepEqual(shortRate(usd({ now: curve('2026-06-05', null, 1, 2) })), { what: 'Risikofreier Zins', reason: 'Kein Wert bis zum Stichtag' })
  assert.deepEqual(shortRate({ what: 'Zinslage', reason: 'x' }), { what: 'Risikofreier Zins', reason: 'x' })
})

test('no fixed sentence or note of fillRates contains a digit', () => {
  for (const lang of ['de', 'en'] as const) {
    const before = getLang()
    setLang(lang)
    try {
      const s = sheet()
      fillRates(s, usd({ inflation: { pct: 2.1, date: '2026-10', kind: 'reported', source: 'EZB' } }))
      assert.ok(s.notes.length >= 2)
      for (const n of s.notes) assert.doesNotMatch(n, /\d/)
    } finally {
      setLang(before)
    }
  }
})

const START = Date.UTC(2025, 0, 1) / 1000
const daily = (symbol: string, n: number): Daily => ({
  symbol,
  currency: 'USD',
  source: 'Alpaca',
  candles: Array.from({ length: n }, (_, i) => {
    const close = 100 + 10 * Math.sin(i / 9) + i * 0.05
    return { time: START + i * 86400, open: close, high: close * 1.01, low: close * 0.99, close, volume: 100 }
  })
})

test('fillMarket adds return and volatility of the index', () => {
  const s = sheet()
  fillMarket(s, daily('SPY', 400))
  assert.equal(fact(s, 'SPY: Rendite 1 Jahr')?.needsDirection, true)
  assert.ok(fact(s, 'SPY: Volatilität 1 Jahr'))
  assert.equal(fact(s, 'SPY: Volatilität 1 Jahr')?.needsDirection, undefined)
  const young = sheet()
  fillMarket(young, daily('SPY', 100))
  assert.equal(fact(young, 'SPY: Rendite 1 Jahr'), undefined)
  assert.ok(young.facts.some((f) => f.label.startsWith('SPY: Volatilität seit ')))
  const none = sheet()
  fillMarket(none, { what: 'Index', reason: 'x' })
  assert.deepEqual([none.facts.length, none.gaps.length], [0, 0])
})

test('the number check accepts a tagged rate and a change in percentage points, in both languages', () => {
  const before = getLang()
  try {
    const cases = [
      ['de', (a: number, b: number) => [`Der Zins für 10 Jahre liegt bei 4,33 % [${a}]`, `Der Zins für 2 Jahre stieg in 12 Monaten um 0,63 Prozentpunkte [${b}]`]],
      ['en', (a: number, b: number) => [`The 10-year yield is 4.33 % [${a}]`, `The 3-month rate rose in 12 months by 0.63 percentage points [${b}]`]]
    ] as const
    for (const [lang, make] of cases) {
      setLang(lang)
      const s = sheet()
      fillRates(s, usd({ ago12m: curve('2025-06-05', 5.1, 4.14, 3.7), now: curve('2026-06-05', 5.73, 4.77, 4.33) }))
      const a = fact(s, 'Zins 10 Jahre') ?? fact(s, '10-year rate')
      const b = s.facts.find((f) => f.value === 0.63)
      assert.ok(a && b, lang)
      for (const sentence of make(a.id, b.id))
        for (const allowed of [ALLOWED.rating, ALLOWED.risk]) {
          const r = checkNumbers(sentence, s.facts, lang, allowed, s.notes)
          assert.deepEqual([r.untagged, r.mismatched], [0, 0], `${lang}: ${r.text}`)
        }
      const own = checkNumbers(lang === 'de' ? 'Abstand 1,13 Prozentpunkte' : 'Gap of 1.13 percentage points', s.facts, lang, ALLOWED.rating, s.notes)
      assert.ok(own.untagged + own.mismatched > 0, lang)
    }
  } finally {
    setLang(before)
  }
})

test('fillRates: reported US inflation is a fact with FRED and its month; a gap goes to the gaps', () => {
  const s = sheet()
  fillRates(s, usd({ reported: { pct: 3.4, date: '2024-04', source: 'FRED' } }))
  const f = fact(s, 'Inflation USA (gegenüber Vorjahr, damaliger Stand)')!
  assert.deepEqual([f.value, f.unit, f.source, f.date], [3.4, 'pct', 'FRED', '2024-04'])
  const g = sheet()
  fillRates(g, usd({ reported: { what: 'Inflation USA (gegenüber Vorjahr, damaliger Stand)', reason: 'Quelle hat nicht geantwortet' } }))
  assert.ok(g.gaps.some((x) => x.what.startsWith('Inflation USA')))
  assert.equal(fact(sheet(), 'Inflation USA (gegenüber Vorjahr, damaliger Stand)'), undefined)
})

test('fillRates: a level missing on the newest day comes from an earlier day, with that date', () => {
  const s = sheet()
  const r = usd({ now: curve('2026-06-05', null, 4.77, 4.33), levels: { m3: { pct: 5.4, date: '2026-06-04' }, y2: { pct: 4.77, date: '2026-06-05' }, y10: { pct: 4.33, date: '2026-06-05' } } })
  fillRates(s, r)
  assert.deepEqual([fact(s, 'Zins 3 Monate')?.value, fact(s, 'Zins 3 Monate')?.date], [5.4, '2026-06-04'])
  assert.equal(fact(s, 'Zins 2 Jahre')?.date, '2026-06-05')
  assert.ok(!s.gaps.some((g) => g.what.startsWith('Zins 3 Monate')))
  assert.deepEqual(shortRate(r), { pct: 5.4, date: '2026-06-04', source: 'US Treasury' })
  // No level within the limit: the rate is a gap, never 0.
  assert.deepEqual(shortRate(usd({ levels: { m3: null, y2: null, y10: null } })), { what: 'Risikofreier Zins', reason: 'Kein Wert bis zum Stichtag' })
})

test('fillRates: 0 and negative rates are facts, a change of 0 too', () => {
  const s = sheet()
  assert.equal(fillRates(s, usd({ now: curve('2020-06-09', 0, -0.6, -0.41), ago3m: curve('2020-03-09', 0.5, -0.6, 0.2), ago12m: null })), true)
  assert.deepEqual(['Zins 3 Monate', 'Zins 2 Jahre', 'Zins 10 Jahre'].map((l) => fact(s, l)?.value), [0, -0.6, -0.41])
  assert.equal(fact(s, 'Zins 3 Monate')?.text, '0,00 %')
  assert.equal(fact(s, 'Zins 2 Jahre, Veränderung 3 Monate (Prozentpunkte)')?.value, 0)
  assert.equal(fact(s, 'Zins 10 Jahre, Veränderung 3 Monate (Prozentpunkte)')?.value, -0.61)
  // 0 above -0.41: the curve is inverse.
  assert.ok(s.notes.includes('Kurzfristige Zinsen liegen über langfristigen (inverse Zinskurve)'))
  assert.deepEqual(shortRate(usd({ now: curve('2020-06-09', 0, -0.6, -0.41) })), { pct: 0, date: '2020-06-09', source: 'US Treasury' })
})

test('fillRates: no 3-month mark gives gaps for the 3-month changes only', () => {
  const s = sheet()
  assert.equal(fillRates(s, usd({ ago3m: null })), true)
  for (const name of ['Zins 2 Jahre', 'Zins 10 Jahre']) {
    assert.deepEqual(s.gaps.find((g) => g.what === `${name}, Veränderung 3 Monate (Prozentpunkte)`)?.reason, 'Kein Wert bis zum Stichtag')
    assert.equal(fact(s, `${name}, Veränderung 3 Monate (Prozentpunkte)`), undefined)
    assert.ok(fact(s, `${name}, Veränderung 12 Monate (Prozentpunkte)`))
  }
})
