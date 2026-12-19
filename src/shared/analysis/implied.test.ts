import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang, setLang } from '../i18n.ts'
import { impliedGrowth, presentValue } from '../compute/valuation.ts'
import { STOCKS } from '../sec/concepts.ts'
import type { Concept, Fundamentals, SecValue } from '../sec/normalize.ts'
import { asOfDay, isGap, type Daily, type Gap } from './asof.ts'
import { newSheet } from './facts.ts'
import { ALLOWED, checkNumbers } from './numberCheck.ts'
import { fillValuation, historyRange, IMPLIED_REFERENCE, weeklyBeta } from './implied.ts'
import type { MarketCap } from './marketCap.ts'

setLang('de')
const near = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`)

test('impliedGrowth finds the growth a present value was made from', () => {
  for (const g of [-20, 0, 10, 60]) near(impliedGrowth(100, 9, presentValue(100, g, 9)) as number, g)
  assert.deepEqual(impliedGrowth(100, 9, presentValue(100, 150, 9) * 1.01), { above: 150 })
  assert.deepEqual(impliedGrowth(100, 9, presentValue(100, -30, 9) * 0.99), { below: -30 })
})

test('presentValue: growth already at the terminal rate is a plain growing perpetuity', () => {
  const r = 0.1
  let pv = 0
  for (let k = 1; k <= 10; k++) pv += (100 * 1.025 ** k) / (1 + r) ** k
  pv += (100 * 1.025 ** 10 * 1.025) / (r - 0.025) / (1 + r) ** 10
  near(presentValue(100, 2.5, 10), pv, 1e-6)
})

test('presentValue: 20 % in year 1 fades linearly to 2.5 % in year 10 (hand-computed), terminal growth 2.5 %', () => {
  // Yearly growth 20, 18.0556, 16.1111, 14.1667, 12.2222, 10.2778, 8.3333, 6.3889, 4.4444, 2.5 (steps of 17.5 / 9).
  // Flows: 120, 141.6667, 164.4907, 187.7936, 210.7461, 232.4062, 251.7733, 267.8589, 279.7637, 286.7578.
  // Their value at 10 % is 1223.4270; the terminal value 286.7578 x 1.025 / 0.075 discounted ten years is 1510.9531.
  near(presentValue(100, 20, 10), 2734.3801, 1e-3)
})

// Weekly closes (Fridays) whose weekly return is `k` times the index's.
const friday = Date.UTC(2023, 0, 6, 21) / 1000
const daily = (symbol: string, closes: number[]): Daily => ({
  symbol, currency: 'USD', source: 'Yahoo', timeZone: 'America/New_York',
  candles: closes.map((close, i) => ({ time: friday + i * 7 * 86400, open: close, high: close, low: close, close, volume: 1 }))
})
function pair(weeks: number, k: number): [Daily, Daily, number] {
  const idx = [100]
  const own = [50]
  for (let i = 1; i < weeks; i++) {
    const r = 0.012 * Math.sin(i * 1.3) + 0.006 * Math.cos(i * 0.7)
    idx.push(idx[i - 1] * (1 + r))
    own.push(own[i - 1] * (1 + k * r))
  }
  return [daily('X', own), daily('SPY', idx), friday + (weeks - 1) * 7 * 86400 + 3600]
}

test('weeklyBeta: 1.5 x the index gives raw 1.5 and adjusted 1.333', () => {
  const [d, b, asOf] = pair(100, 1.5)
  const r = weeklyBeta(d, b, asOf)
  assert.ok(!isGap(r))
  near(r.raw, 1.5, 0.05)
  near(r.beta, (2 / 3) * 1.5 + 1 / 3, 0.04)
  assert.equal(r.clamped, false)
  assert.equal(r.weeks, 99)
  // The beta facts are dated and sourced by the price series, not the SEC.
  assert.deepEqual([r.source, r.date], ['Yahoo', asOfDay(asOf, 'America/New_York')])
})

test('weeklyBeta: a raw beta of 4 is held at 2.5 and marked', () => {
  const [d, b, asOf] = pair(100, 4)
  const r = weeklyBeta(d, b, asOf)
  assert.ok(!isGap(r))
  assert.equal(r.beta, 2.5)
  assert.equal(r.clamped, true)
})

test('weeklyBeta: fewer than 60 weekly returns is a gap; later data is not used', () => {
  const [d, b, asOf] = pair(50, 1.5)
  assert.ok(isGap(weeklyBeta(d, b, asOf)))
  const [d2, b2] = pair(100, 1.5)
  // cut-off after week 50: only 50 weeks are known
  assert.ok(isGap(weeklyBeta(d2, b2, friday + 49 * 7 * 86400 + 3600)))
})

// Daily candles Monday to Sunday; only the Sunday close (the last day of the ISO week) carries the real weekly path,
// the other days are noise. Beyond five years the relation is the opposite (beta -2), so a window of 6 years shows.
const MON = Date.UTC(2021, 0, 4, 17) / 1000 // a Monday, noon New York
function noisyDaily(symbol: string, weeks: number, own: boolean): Daily {
  const candles: Daily['candles'] = []
  let level = own ? 50 : 100
  for (let w = 0; w < weeks; w++) {
    const r = 0.012 * Math.sin(w * 1.3) + 0.006 * Math.cos(w * 0.7)
    const old = w < weeks - 263
    level *= 1 + (own ? (old ? -2 : 1.5) * r : r)
    for (let d = 0; d < 7; d++) {
      const close = d === 6 ? level : level * (1 + 0.15 * Math.sin(w * 3.1 + d * 1.7 + (own ? 0.5 : 0)))
      const time = MON + (w * 7 + d) * 86400
      candles.push({ time, open: close, high: close, low: close, close, volume: 1 })
    }
  }
  return { symbol, currency: 'USD', source: 'Yahoo', timeZone: 'America/New_York', candles }
}

test('weeklyBeta: uses the last close of each Monday-to-Sunday ISO week and only the five years up to the cut-off', () => {
  const weeks = 340
  const asOf = MON + (weeks * 7 - 1) * 86400 + 3600 * 12
  const r = weeklyBeta(noisyDaily('X', weeks, true), noisyDaily('SPY', weeks, false), asOf)
  assert.ok(!isGap(r))
  near(r.raw, 1.5, 0.05)
  // 5 years = 1826 days = 260 weekly returns; a 2-year window would give 104, a 6-year window 313 and a wrong beta
  assert.ok(r.weeks >= 258 && r.weeks <= 262, String(r.weeks))
})

const END = (y: number): string => `${y}-12-31`
type Series = Partial<Record<Concept, (y: number) => number>>
function fund(years: number[], rows: Series, extra: { sic?: number | null; marks?: Partial<Record<Concept, { meaning: string }>> } = {}): Fundamentals {
  const f: Fundamentals = {
    cik: '1', name: 'X', sic: extra.sic === undefined ? 3571 : extra.sic, currency: 'USD', asOf: 0,
    lastReport: { form: '10-K', end: END(years.at(-1) as number), filed: '2025-02-10' },
    taxonomy: 'us-gaap',
    lastAnnual: { end: END(years.at(-1) as number), filed: '2025-02-10', form: '10-K' },
    yearEnds: years.map(END), annual: {}, balances: {}, latest: {}, notReported: {}
  }
  for (const [c, fn] of Object.entries(rows) as [Concept, (y: number) => number][]) {
    const m = extra.marks?.[c]
    ;(STOCKS.has(c) ? f.balances : f.annual)[c] = years.map((y): SecValue => ({
      value: fn(y), end: END(y), start: `${y}-01-01`, filed: '2025-02-10', form: '10-K', accn: 'a', tag: c,
      mark: m ? 'substitute' : 'exact', ...(m && { meaning: m.meaning })
    }))
  }
  return f
}
const YEARS = [2019, 2020, 2021, 2022, 2023, 2024]
const rev = (y: number): number => 1000 * 1.05 ** (y - 2019)
const good: Series = { revenue: rev, cfo: (y) => 0.2 * rev(y), capex: (y) => 0.1 * rev(y) }
const rate = { pct: 4, date: '2025-03-01' }
const beta = { beta: 1.2, raw: 1.05, weeks: 100, clamped: false, source: 'Yahoo', date: '2025-02-28' }
// Rate 4 + 1.2 x 5 = 10 %; the base is 10 % of the last revenue.
const base = 0.1 * rev(2024)
const cap = (value: number, extra: Partial<MarketCap> = {}): MarketCap => ({ value, shares: value, factor: 1, date: '2025-03-01', currency: 'USD', ...extra })
const run = (f: Fundamentals, c: MarketCap | Gap, b: ReturnType<typeof weeklyBeta>, r: typeof rate | Gap, replay = false) => {
  const s = newSheet('fundamentals' as never, ['X'], 0, 'de')
  fillValuation(s, f, c, b, r, replay)
  return s
}
const fact = (s: ReturnType<typeof run>, label: string) => s.facts.find((x) => x.label === label)
const MAIN = 'Vom Kurs unterstelltes Wachstum des freien Cashflows im ersten Jahr, danach über zehn Jahre auslaufend'
const AGAINST = 'Verglichen wird mit dem eigenen Umsatzwachstum, nicht mit dem freien Cashflow.'

test('historyRange: rolling 3-year rates of 11 years, held within -10 and +30', () => {
  const years = Array.from({ length: 11 }, (_, i) => 2014 + i)
  const rates = [0, -50, 0, 10, 10, 20, 100, 5, 5, 5, 5] // yearly growth per year, first entry unused
  const level: Record<number, number> = {}
  years.forEach((y, i) => (level[y] = i ? level[y - 1] * (1 + rates[i] / 100) : 100))
  const h = historyRange(fund(years, { revenue: (y) => level[y] }))
  assert.ok(!isGap(h))
  assert.equal(h.years, 11)
  // 8 rates: -10 (clamped from -18), 5, 5, 6.6, 13.3, 30, 30, 30 (clamped); the median is the mean of 6.6 and 13.3
  assert.equal(h.low, -10)
  assert.equal(h.high, 30)
  near(h.mid, ((1.21 ** (1 / 3) - 1) * 100 + (1.452 ** (1 / 3) - 1) * 100) / 2, 1e-6)
})

test('historyRange: fewer than 4 years is a gap', () => {
  assert.ok(isGap(historyRange(fund([2022, 2023, 2024], { revenue: rev }))))
})

test('normal case: implied growth, both discount shifts, history, distance, reference', () => {
  const s = run(fund(YEARS, good), cap(presentValue(base, 10, 10)), beta, rate)
  assert.deepEqual(s.gaps.map((g) => g.what), [])
  const main = fact(s, MAIN)
  assert.ok(main)
  near(main.value, 10)
  const lower = fact(s, 'Unterstelltes Wachstum bei einem um einen Punkt niedrigeren Abzinsungssatz')
  const higher = fact(s, 'Unterstelltes Wachstum bei einem um einen Punkt höheren Abzinsungssatz')
  assert.ok(lower && higher && lower.value < main.value && main.value < higher.value)
  near(fact(s, 'Abzinsungssatz')!.value, 10, 1e-9)
  for (const part of ['Tief', 'Mitte', 'Hoch']) near(fact(s, `Eigenes Umsatzwachstum, ${part} (rollierende 3 Jahre)`)!.value, 5)
  near(fact(s, 'Umsatzwachstum pro Jahr, 3 Jahre')!.value, 5)
  near(fact(s, 'Umsatzwachstum pro Jahr, 5 Jahre')!.value, 5)
  near(fact(s, 'Abstand des unterstellten Wachstums zur Mitte (Prozentpunkte)')!.value, 5)
  assert.ok(IMPLIED_REFERENCE.firms > 0)
  assert.equal(s.facts.filter((x) => x.label.startsWith('Markt-Referenz')).length, 4)
  // Percentage points carry no "%" (2-4d: the sources showed "22.09 %").
  for (const f of s.facts.filter((x) => x.label.includes('(Prozentpunkte)'))) assert.equal(f.unit, 'ratio', f.label)
  assert.equal(fact(s, 'Markt-Referenz: Zahl der Firmen')!.value, IMPLIED_REFERENCE.firms)
  // The firm count is a fact of its own; a figure in the source text would be copied untagged.
  assert.ok(s.facts.every((x) => !x.label.startsWith('Markt-Referenz') || !/\d/.test(x.source)))
  assert.deepEqual(s.notes.filter((n) => !/Hälfte/.test(n) && n !== AGAINST), [])
})

test('no price, no value in money, no distance to the market cap', () => {
  const s = run(fund(YEARS, good), cap(presentValue(base, 10, 10)), beta, rate, true)
  const banned = /Wert je Aktie|fairer Wert|Kursziel|unter dem Börsenwert|über dem Börsenwert/i
  for (const x of s.facts) {
    assert.notEqual(x.unit, 'price')
    assert.doesNotMatch(x.label, banned)
  }
  for (const n of [...s.notes, ...s.gaps.map((g) => g.reason)]) assert.doesNotMatch(n, banned)
})

test('replay adds the reference note, live does not', () => {
  const s = run(fund(YEARS, good), cap(presentValue(base, 10, 10)), beta, rate, true)
  assert.deepEqual(s.notes.filter((n) => !/Hälfte/.test(n) && n !== AGAINST), [`Referenz vom ${IMPLIED_REFERENCE.date}; sie kann nach dem Stichtag entstanden sein.`])
})

test('a price above what 150 % growth gives is shown as "more than", not as a number', () => {
  const s = run(fund(YEARS, good), cap(presentValue(base, 150, 10) * 2), beta, rate)
  assert.equal(fact(s, MAIN), undefined)
  assert.equal(fact(s, `${MAIN}: mehr als`)?.value, 150)
  assert.ok(s.gaps.some((g) => g.what.startsWith('Abstand')))
})

test('gaps: negative cash flow, finance firm, no rate, no market cap, too few years', () => {
  const c = cap(1e6)
  const neg = run(fund(YEARS, { ...good, cfo: (y) => 0.05 * rev(y) }), c, beta, rate)
  assert.deepEqual(neg.gaps, [{ what: 'Was der Kurs unterstellt', reason: 'negativer freier Cashflow – Rechnung nicht möglich' }])
  assert.equal(neg.facts.length, 0)
  assert.equal(run(fund(YEARS, good, { sic: 6022 }), c, beta, rate).gaps[0].reason, 'nicht sinnvoll bei Finanzfirmen')
  const noRate = run(fund(YEARS, good), c, beta, { what: 'Zins 10 Jahre', reason: 'Quelle hat nicht geantwortet' })
  assert.match(noRate.gaps[0].reason, /Zins 10 Jahre/)
  assert.equal(run(fund(YEARS, good), { what: 'Börsenwert', reason: 'Keine Kurse' }, beta, rate).gaps[0].reason, 'Keine Kurse')
  const few = run(fund([2023, 2024], good), c, beta, rate)
  assert.equal(few.gaps[0].reason, 'Geschäftsjahr vor 2023-12-31 fehlt')
  const noCapex = run(fund(YEARS, { revenue: rev, cfo: good.cfo }), c, beta, rate)
  assert.match(noCapex.gaps[0].reason, /^Bestandteil fehlt: Investitionen \(2022-12-31, 2023-12-31, 2024-12-31\)$/)
})

test('a beta gap calculates with beta 1 and says why', () => {
  const s = run(fund(YEARS, good), cap(presentValue(base, 10, 9)), { what: 'Beta', reason: 'Weniger als 60 Wochenrenditen' }, rate)
  near(fact(s, MAIN)!.value, 10)
  near(fact(s, 'Abzinsungssatz')!.value, 9, 1e-9)
  assert.deepEqual(s.notes.filter((n) => !/Hälfte/.test(n) && n !== AGAINST), ['Beta eins angenommen: Weniger als 60 Wochenrenditen'])
  assert.equal(fact(s, 'Beta (angepasst)'), undefined)
})

test('substitutes and an approximate share count are named', () => {
  const s = run(
    { ...fund(YEARS, good, { marks: { capex: { meaning: 'Sachanlagen und andere Anlagen' } } }), latest: { shares: { value: 1, end: '2024-12-31', filed: '2025-02-10', form: '10-K', accn: 'a', tag: 'W', mark: 'substitute', meaning: 'gewichteter Durchschnitt statt Stand am Stichtag' } } },
    cap(presentValue(base, 10, 10), { approx: true }), beta, rate
  )
  assert.ok(s.notes.includes('Freier Cashflow: Investitionen ersatzweise: Sachanlagen und andere Anlagen'))
  assert.ok(s.notes.includes('Börsenwert: ersatzweise: gewichteter Durchschnitt statt Stand am Stichtag'))
})

// A margin that changes every year: 0.05 + 0.02 per year, so the mean of the last three (0.13) differs from the last (0.15).
const sloped: Series = { revenue: rev, cfo: (y) => (0.15 + 0.02 * (y - 2019)) * rev(y), capex: (y) => 0.1 * rev(y) }
const slopedBase = 0.13 * rev(2024)

test('the base is the mean FCF margin of the last three years times the last revenue', () => {
  const s = run(fund(YEARS, sloped), cap(presentValue(slopedBase, 10, 10)), beta, rate)
  near(fact(s, MAIN)!.value, 10)
})

test('a year inside the last three without capex is a gap that names it, never paired by position', () => {
  const f = fund(YEARS, sloped)
  f.annual.capex = f.annual.capex!.filter((v) => v.end !== END(2022))
  const s = run(f, cap(presentValue(slopedBase, 10, 10)), beta, rate)
  assert.equal(s.facts.length, 0)
  assert.deepEqual(s.gaps, [{ what: 'Was der Kurs unterstellt', reason: 'Bestandteil fehlt: Investitionen (2022-12-31)' }])
})

test('missing capex in the newest year is a gap, old years are not used instead', () => {
  const f = fund(YEARS, sloped)
  f.annual.capex = f.annual.capex!.filter((v) => v.end !== END(2024))
  const s = run(f, cap(1e6), beta, rate)
  assert.equal(s.facts.length, 0)
  assert.equal(s.gaps[0].reason, 'Bestandteil fehlt: Investitionen (2024-12-31)')
})

test('history: only the last 10 years count, older extreme growth is ignored', () => {
  const years = Array.from({ length: 16 }, (_, i) => 2009 + i)
  // doubles every year up to 2014, then 5 % a year
  const h = historyRange(fund(years, { revenue: (y) => 1000 * (y <= 2014 ? 2 ** (y - 2014) : 1.05 ** (y - 2014)) }))
  assert.ok(!isGap(h))
  near(h.low, 5, 1e-9)
  near(h.mid, 5, 1e-9)
  near(h.high, 5, 1e-9)
  assert.equal(h.years, 11)
})

test('an unusable discount rate is no number: impliedGrowth is NaN, the 1-point shift becomes a gap', () => {
  assert.ok(Number.isNaN(impliedGrowth(100, 2.1, 5000) as number))
  // rate 0.5 + 0.5 x 5 = 3 %: the shift to 2 % lies below the terminal growth
  const lowBeta = { ...beta, beta: 0.5, raw: 0.1, clamped: true }
  const s = run(fund(YEARS, good), cap(presentValue(base, 10, 3)), lowBeta, { pct: 0.5, date: '2025-03-01' })
  near(fact(s, MAIN)!.value, 10)
  assert.equal(s.facts.some((x) => x.label.startsWith('Unterstelltes Wachstum bei einem um einen Punkt niedrigeren')), false)
  assert.ok(s.gaps.some((g) => g.what.startsWith('Unterstelltes Wachstum bei einem um einen Punkt niedrigeren')))
  assert.ok(fact(s, 'Unterstelltes Wachstum bei einem um einen Punkt höheren Abzinsungssatz'))
  // a negative euro yield (2019–2022): -0.4 + 0.5 x 5 = 2.1 % lies below the terminal growth, a gap and no figure
  const neg = run(fund(YEARS, good), cap(presentValue(base, 10, 3)), lowBeta, { pct: -0.4, date: '2020-06-09' })
  assert.deepEqual(neg.facts, [])
  assert.ok(neg.gaps.some((g) => g.what === 'Was der Kurs unterstellt' && g.reason === 'nicht berechenbar'))
  // with beta one the same yield gives 4.6 %, a normal figure
  near(fact(run(fund(YEARS, good), cap(presentValue(base, 10, 4.6)), { ...beta, beta: 1 }, { pct: -0.4, date: '2020-06-09' }), MAIN)!.value, 10)
})

test('a revenue substitute is labelled for revenue, a capex substitute for free cash flow', () => {
  const s = run(
    fund(YEARS, good, { marks: { revenue: { meaning: 'nur Warenumsatz' }, capex: { meaning: 'Sachanlagen und andere Anlagen' } } }),
    cap(presentValue(base, 10, 10)), beta, rate
  )
  assert.ok(s.notes.includes('Umsatz: ersatzweise: nur Warenumsatz'))
  assert.ok(s.notes.includes('Freier Cashflow: Investitionen ersatzweise: Sachanlagen und andere Anlagen'))
})

test('fillValuation short (the rating): at most 8 facts, implied growth against own middle and the market reference, no rate or beta', () => {
  const s = newSheet('rating', ['X'], 0, 'de')
  fillValuation(s, fund(YEARS, good), cap(presentValue(base, 10, 10)), beta, rate, false, true)
  assert.equal(s.facts.length, 8)
  const labels = s.facts.map((x) => x.label)
  for (const l of [MAIN, 'Unterstelltes Wachstum bei einem um einen Punkt niedrigeren Abzinsungssatz', 'Unterstelltes Wachstum bei einem um einen Punkt höheren Abzinsungssatz', 'Eigenes Umsatzwachstum, Mitte (rollierende 3 Jahre)', 'Abstand des unterstellten Wachstums zur Mitte (Prozentpunkte)'])
    assert.ok(labels.includes(l), l)
  assert.equal(labels.filter((l) => l.startsWith('Markt-Referenz')).length, 3)
  assert.ok(!labels.some((l) => l === 'Abzinsungssatz' || /Beta|Tief|Hoch|pro Jahr/.test(l)), labels.join('|'))
  for (const x of s.facts) assert.notEqual(x.unit, 'price')
  const bank = newSheet('rating', ['X'], 0, 'de')
  fillValuation(bank, fund(YEARS, good, { sic: 6021 }), cap(1), beta, rate, false, true)
  assert.deepEqual(bank.gaps.map((g) => g.reason), ['nicht sinnvoll bei Finanzfirmen'])
})

test('the discount rate names the Treasury and its day; the beta facts name the price source and its day', () => {
  const s = run(fund(YEARS, good), cap(presentValue(base, 10, 10)), beta, rate)
  const r = fact(s, 'Abzinsungssatz')!
  assert.deepEqual([r.source, r.date], ['US-Finanzministerium (Zins 10 Jahre) und Beta', rate.date])
  for (const l of ['Beta (angepasst)', 'Beta (roh, Wochenrenditen)']) assert.deepEqual([fact(s, l)?.source, fact(s, l)?.date], ['Yahoo', '2025-02-28'], l)
  // Everything else stays with the SEC filing and the market cap.
  assert.match(fact(s, MAIN)!.source, /^SEC \(10-K vom 2025-02-10\); Börsenwert 2025-03-01$/)
})

// Revenue growing 50 % a year: every rolling 3-year rate is held at +30.
const fast: Series = { revenue: (y) => 1000 * 1.5 ** (y - 2019), cfo: (y) => 0.2 * 1000 * 1.5 ** (y - 2019), capex: (y) => 0.1 * 1000 * 1.5 ** (y - 2019) }
const CLAMP = 'Eigenes Umsatzwachstum: einzelne Raten auf die feste Spanne begrenzt'

test('a held own growth rate is marked by a note without figures, in the full and the short form', () => {
  const h = historyRange(fund(YEARS, fast))
  assert.ok(!isGap(h))
  assert.deepEqual([h.high, h.clamped], [30, true])
  const steady = historyRange(fund(YEARS, good))
  assert.ok(!isGap(steady) && steady.clamped === false)
  const full = run(fund(YEARS, fast), cap(1e6), beta, rate)
  assert.ok(full.notes.includes(CLAMP), full.notes.join('|'))
  const short = newSheet('rating', ['X'], 0, 'de')
  fillValuation(short, fund(YEARS, fast), cap(1e6), beta, rate, false, true)
  assert.ok(short.notes.includes(CLAMP), short.notes.join('|'))
  assert.ok(!run(fund(YEARS, good), cap(1e6), beta, rate).notes.includes(CLAMP))
  assert.doesNotMatch(CLAMP, /\d/)
  const before = getLang()
  try {
    setLang('en')
    const en = run(fund(YEARS, fast), cap(1e6), beta, rate)
    assert.ok(en.notes.includes('Own revenue growth: some rates held within the fixed range'), en.notes.join('|'))
    // Gap reasons in plain words, in English too.
    assert.equal(run(fund([2023, 2024], good), cap(1e6), beta, rate).gaps[0].reason, 'Fiscal year before 2023-12-31 missing')
  } finally {
    setLang(before)
  }
})

const INSIDE = 'Der Abstand liegt innerhalb der mittleren Hälfte des Marktes.'
const ABOVE = 'Der Abstand liegt über der mittleren Hälfte des Marktes.'
const BELOW = 'Der Abstand liegt unter der mittleren Hälfte des Marktes.'
const USUAL = 'Bei den meisten Firmen liegt das unterstellte Wachstum über der eigenen Geschichte; erst ein Abstand außerhalb der mittleren Hälfte des Marktes ist auffällig.'

test('the distance note says where the distance lies against the middle half of the market, full and short, without figures', () => {
  const all = [INSIDE, ABOVE, BELOW]
  // Own middle is 5 %: implied 10 % is +5 pp (inside), 25 % is +20 pp (above), 2 % is -3 pp (below).
  for (const [growth, want] of [[10, INSIDE], [25, ABOVE], [2, BELOW]] as const) {
    const c = cap(presentValue(base, growth, 10))
    const full = run(fund(YEARS, good), c, beta, rate)
    const short = newSheet('rating', ['X'], 0, 'de')
    fillValuation(short, fund(YEARS, good), c, beta, rate, false, true)
    for (const s of [full, short]) {
      assert.deepEqual(s.notes.filter((n) => all.includes(n)), [want], s.notes.join('|'))
      assert.ok(s.notes.includes(USUAL))
    }
  }
  for (const n of [...all, USUAL]) assert.doesNotMatch(n, /\d/)
  assert.ok(!run(fund(YEARS, good, { sic: 6021 }), cap(1), beta, rate).notes.includes(USUAL))
})

test('every label and note copied from the sheet passes the number check, full and short, in German and English', () => {
  const before = getLang()
  try {
    for (const lang of ['de', 'en'] as const) {
      setLang(lang)
      // The real gap of too few weeks, too: its reason ends up in the note.
      const few = weeklyBeta(...pair(20, 1.5))
      assert.ok(isGap(few))
      const betas: ReturnType<typeof weeklyBeta>[] = [beta, { ...beta, beta: 2.5, raw: 3.4, clamped: true }, few]
      for (const b of betas) for (const short of [false, true]) for (const replay of [false, true]) {
        const s = newSheet(short ? 'rating' : 'valuation', ['X'], 0, lang)
        fillValuation(s, fund(YEARS, good), cap(presentValue(base, 10, 10)), b, rate, replay, short)
        const allowed = ALLOWED[short ? 'rating' : 'valuation']
        const text = [...s.notes, ...s.facts.map((f) => `${f.label}: ${f.text} [${f.id}].`)].join('\n')
        const r = checkNumbers(text, s.facts, lang, allowed, s.notes)
        assert.deepEqual([r.untagged, r.mismatched], [0, 0], r.text)
      }
      // The labels of the discount shifts and the beta notes carry no digit for a model to copy.
      const s = newSheet('valuation', ['X'], 0, lang)
      fillValuation(s, fund(YEARS, good), cap(presentValue(base, 10, 10)), { ...beta, clamped: true }, rate, false)
      fillValuation(s, fund(YEARS, good), cap(presentValue(base, 10, 10)), weeklyBeta(...pair(20, 1.5)), rate, false)
      const shifts = s.facts.filter((f) => /Abzinsungssatz|discount rate/.test(f.label) && f.unit === 'pct' && !/^(Abzinsungssatz|Discount rate)$/.test(f.label))
      assert.equal(shifts.length, 4, s.facts.map((f) => f.label).join('|'))
      for (const t of [...shifts.map((f) => f.label), ...s.notes.filter((n) => /Beta/.test(n))]) assert.doesNotMatch(t, /\d/, t)
      // A model that writes the shift as the label does passes.
      const shift = lang === 'de' ? `Bei einem um einen Punkt niedrigeren Abzinsungssatz liegt es bei ${shifts[0].text} [${shifts[0].id}].` : `At a discount rate one point lower it is ${shifts[0].text} [${shifts[0].id}].`
      assert.deepEqual([checkNumbers(shift, s.facts, lang, ALLOWED.valuation).untagged, checkNumbers(shift, s.facts, lang, ALLOWED.valuation).mismatched], [0, 0], shift)
    }
  } finally {
    setLang(before)
  }
})

test('the distance notes pass the number check in German and English', () => {
  const before = getLang()
  try {
    for (const lang of ['de', 'en'] as const) {
      setLang(lang)
      const s = newSheet('rating', ['X'], 0, lang)
      fillValuation(s, fund(YEARS, good), cap(presentValue(base, 25, 10)), beta, rate, false, true)
      const mine = s.notes.filter((n) => /Hälfte|middle half/.test(n))
      assert.equal(mine.length, 2, s.notes.join('|'))
      const r = checkNumbers(mine.join('\n'), s.facts, lang)
      assert.deepEqual([r.untagged, r.mismatched], [0, 0], r.text)
      assert.ok(mine.some((n) => /above the middle half of the market/.test(n)) === (lang === 'en'))
    }
  } finally {
    setLang(before)
  }
})

test('the discount rate names its source by reporting currency, without digits for the ECB; USD stays as it was', () => {
  const eur = run({ ...fund(YEARS, good), currency: 'EUR' }, cap(presentValue(base, 10, 10), { currency: 'EUR' }), beta, rate)
  const r = fact(eur, 'Abzinsungssatz')!
  assert.deepEqual([r.source, r.date], ['EZB-Zinskurve (zehnjährige Staatsanleihen, AAA) und Beta', rate.date])
  assert.ok(!/\d/.test(r.source))
  assert.equal(fact(run(fund(YEARS, good), cap(presentValue(base, 10, 10)), beta, rate), 'Abzinsungssatz')!.source, 'US-Finanzministerium (Zins 10 Jahre) und Beta')
})

test('a rate in another currency than USD or EUR is never labelled with a source: the block is a gap', () => {
  const s = run({ ...fund(YEARS, good), currency: 'GBP' }, cap(presentValue(base, 10, 10), { currency: 'GBP' }), beta, rate)
  assert.equal(s.facts.length, 0)
  assert.deepEqual(s.gaps, [{ what: 'Was der Kurs unterstellt', reason: 'Bestandteil fehlt: Zins 10 Jahre (Zins für GBP nicht verfügbar)' }])
})

test('the market reference of US firms is named as such for 20-F and 40-F filers and home listings, not for a US 10-K firm', () => {
  const NOTE = 'Die Markt-Referenz stammt von US-Firmen.'
  const sheetOf = (form: string, symbol: string, short = false) => {
    const f = { ...fund(YEARS, good), lastAnnual: { end: END(2024), filed: '2025-02-10', form } }
    const s = newSheet(short ? 'rating' : 'valuation', [symbol], 0, 'de')
    fillValuation(s, f, cap(presentValue(base, 10, 10)), beta, rate, false, short)
    return s
  }
  for (const [form, symbol] of [['20-F', 'BP'], ['20-F/A', 'TSM'], ['40-F', 'CNI'], ['10-K', 'SAP.DE']]) {
    for (const short of [false, true]) assert.ok(sheetOf(form, symbol, short).notes.includes(NOTE), `${form} ${symbol} ${short}`)
  }
  assert.ok(!sheetOf('10-K', 'MSFT').notes.includes(NOTE))
  // No reference facts, no note: a valuation gap stays a gap.
  const s = newSheet('valuation', ['BP'], 0, 'de')
  fillValuation(s, { ...fund(YEARS, good), lastAnnual: { end: END(2024), filed: '2025-02-10', form: '20-F' } }, { what: 'Börsenwert', reason: 'x' }, beta, rate, false)
  assert.ok(!s.notes.includes(NOTE))
})

test('the implied growth says what it is: free cash flow, its first year, fading over ten years; compared with revenue growth; no digits', () => {
  const before = getLang()
  try {
    for (const [lang, what, years] of [['de', /freien Cashflows/, /zehn Jahre/], ['en', /free cash flow/, /ten years/]] as const) {
      setLang(lang)
      const s = run(fund(YEARS, good), cap(presentValue(base, 10, 10)), beta, rate)
      const main = s.facts[0]
      assert.match(main.label, what)
      assert.match(main.label, years)
      assert.doesNotMatch(main.label, /\d/)
      const against = s.notes.filter((n) => /Umsatzwachstum|revenue growth/.test(n) && !/Hälfte|middle half/.test(n))
      assert.equal(against.length, 1, lang)
      assert.doesNotMatch(against[0], /\d/)
    }
  } finally {
    setLang(before)
  }
})

test('without the distance to the middle there is no note on what the growth is compared with', () => {
  const s = run(fund([2022, 2023, 2024], good), cap(presentValue(base, 10, 10)), beta, rate)
  assert.ok(s.gaps.some((g) => g.what.startsWith('Abstand')))
  assert.ok(!s.notes.includes(AGAINST))
})
