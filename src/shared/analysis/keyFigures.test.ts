import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { SecCompany } from '../../data/sec/company.ts'
import { setLang } from '../i18n.ts'
import { normalize, type Fundamentals } from '../sec/normalize.ts'
import { isGap, type Daily, type Gap } from './asof.ts'
import { limitList, newSheet, type FactSheet } from './facts.ts'
import { fillKeyFigures } from './keyFigures.ts'
import type { MarketCap } from './marketCap.ts'

setLang('de')
afterEach(() => setLang('de'))
const at = (day: string) => Date.parse(`${day}T17:00:00Z`) / 1000

type Year = number
const BALANCE = new Set(['CashAndCashEquivalentsAtCarryingValue', 'MarketableSecuritiesCurrent', 'LongTermDebtNoncurrent', 'LongTermDebt', 'DebtCurrent'])
/** SEC facts from yearly values; each year's report also names the year before, as a 10-K does. */
function firm(tags: Record<string, Record<Year, number>>, o: { sic?: number; asOf?: string } = {}): Fundamentals {
  const unit = (tag: string) => (tag.includes('PerShare') ? 'USD/shares' : 'USD')
  const row = (tag: string, year: Year, of: Year, val: number) =>
    ({ ...(BALANCE.has(tag) ? {} : { start: `${of}-01-01` }), end: `${of}-12-31`, val, accn: `a-${year}`, form: '10-K', filed: `${year + 1}-02-10` })
  const gaap: Record<string, unknown> = { Assets: { units: { USD: [2024, 2025, 2026].map((y) => row('CashAndCashEquivalentsAtCarryingValue', y, y, 1e12)) } } }
  for (const [tag, v] of Object.entries(tags))
    gaap[tag] = { units: { [unit(tag)]: Object.entries(v).flatMap(([y, val]) => [row(tag, +y, +y, val), ...(+y - 1 in v ? [row(tag, +y, +y - 1, v[+y - 1])] : [])]) } }
  const f = normalize({ cik: '1', name: 'X', sic: o.sic ?? 3571, facts: { 'us-gaap': gaap } } as SecCompany, at(o.asOf ?? '2027-06-01'))
  assert.ok(!isGap(f), JSON.stringify(f))
  return f
}
const bn = (a: number, b: number, c = b * 0.8): Record<Year, number> => ({ 2026: a * 1e9, 2025: b * 1e9, 2024: c * 1e9 })
const TAGS = {
  Revenues: bn(100, 80, 64),
  GrossProfit: bn(40, 30),
  NetIncomeLoss: bn(20, 15),
  EarningsPerShareDiluted: { 2026: 2.0, 2025: 1.6, 2024: 1.0 },
  NetCashProvidedByUsedInOperatingActivities: bn(30, 25),
  PaymentsToAcquirePropertyPlantAndEquipment: bn(5, 4),
  PaymentsOfDividends: bn(4, 3),
  PaymentsForRepurchaseOfCommonStock: bn(11, 9),
  CashAndCashEquivalentsAtCarryingValue: bn(10, 9),
  MarketableSecuritiesCurrent: bn(5, 5),
  LongTermDebtNoncurrent: bn(20, 21),
  DebtCurrent: bn(3, 2)
}
const cap: MarketCap = { value: 500e9, shares: 10e9, factor: 1, date: '2027-05-28', currency: 'USD' }
const d: Daily = { symbol: 'X', candles: [], currency: 'USD', source: 'Yahoo' }

function sheet(f: Fundamentals, c: MarketCap | Gap = cap, adr = false, daily = d): FactSheet {
  const s = newSheet('rating', ['X'], at('2027-06-01'), 'de')
  fillKeyFigures(s, f, c, daily, { adr })
  return s
}
const value = (s: FactSheet, label: string): number => {
  const f = s.facts.find((x) => x.label === label)
  assert.ok(f, `${label} fehlt in:\n${s.facts.map((x) => x.label).join('\n')}\n${JSON.stringify(s.gaps)}`)
  return f.value
}
const gapOf = (s: FactSheet, part: string) => s.gaps.find((g) => g.what.includes(part))

test('fillKeyFigures: the figures of the last fiscal year, computed from the report', () => {
  const s = sheet(firm(TAGS))
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)
  near(value(s, 'Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr)'), 25)
  // Enterprise value: cap + debt (20 + 3) − cash and securities (10 + 5).
  near(value(s, 'Unternehmenswert zu Umsatz'), 5.08)
  near(value(s, 'Umsatzwachstum zum Vorjahr'), 25)
  near(value(s, 'Gewinn je Aktie (verwässert), letztes Geschäftsjahr'), 2)
  near(value(s, 'Gewinn je Aktie (verwässert), Veränderung zum Vorjahr'), 25)
  near(value(s, 'Rohmarge, letztes Geschäftsjahr'), 40)
  near(value(s, 'Rohmarge, Veränderung zum Vorjahr (Prozentpunkte)'), 2.5)
  near(value(s, 'Freier Cashflow (Mrd. USD), letztes Geschäftsjahr'), 25)
  near(value(s, 'Cashflow-Rendite (freier Cashflow zum Börsenwert)'), 5)
  near(value(s, 'Ausschüttung an Aktionäre (Mrd. USD), letztes Geschäftsjahr'), 15)
  near(value(s, 'Ausschüttung zu freiem Cashflow'), 60)
  near(value(s, 'Bargeld und kurzfristige Wertpapiere (Mrd. USD), letztes Geschäftsjahr'), 15)
  near(value(s, 'Finanzschulden (Mrd. USD), letztes Geschäftsjahr'), 23)
  assert.deepEqual(s.gaps, [])
})

test('fillKeyFigures: a bank keeps P/E, growth, EPS and payout; the rest is a gap, never a zero', () => {
  const s = sheet(firm(TAGS, { sic: 6021 }))
  for (const l of ['Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr)', 'Umsatzwachstum zum Vorjahr', 'Gewinn je Aktie (verwässert), letztes Geschäftsjahr', 'Ausschüttung an Aktionäre (Mrd. USD), letztes Geschäftsjahr']) value(s, l)
  for (const l of ['Unternehmenswert', 'Freier Cashflow', 'Cashflow-Rendite', 'Rohmarge', 'Bargeld', 'Finanzschulden']) {
    assert.ok(!s.facts.some((f) => f.label.startsWith(l)), l)
    assert.equal(gapOf(s, l)?.reason, 'nicht sinnvoll bei Finanzfirmen', l)
  }
  assert.ok(s.facts.every((f) => f.value !== 0))
})

test('fillKeyFigures: an ADR has no market cap: no P/E and no yield, its EPS is per ordinary share', () => {
  const reason = 'Börsenwert nicht sicher: Verhältnis von gehandeltem Papier zu Aktie unbekannt'
  const s = sheet(firm(TAGS), { what: 'Börsenwert', reason }, true)
  for (const l of ['Kurs-Gewinn-Verhältnis', 'Unternehmenswert zu Umsatz', 'Cashflow-Rendite']) {
    assert.ok(!s.facts.some((f) => f.label.startsWith(l)), l)
    assert.equal(gapOf(s, l)?.reason, reason, l)
  }
  value(s, 'Freier Cashflow (Mrd. USD), letztes Geschäftsjahr')
  assert.ok(s.notes.some((n) => n.startsWith('Gewinn je Aktie (verwässert)') && n.includes('ADR')))
})

test('fillKeyFigures: without the year before the changes are gaps; a loss gives no P/E', () => {
  const one = Object.fromEntries(Object.entries(TAGS).map(([k, v]) => [k, { 2026: v[2026] }]))
  const s = sheet(firm({ ...one, NetIncomeLoss: { 2026: -1e9 } }))
  for (const l of ['Umsatzwachstum zum Vorjahr', 'Gewinn je Aktie (verwässert), Veränderung zum Vorjahr', 'Rohmarge, Veränderung zum Vorjahr (Prozentpunkte)'])
    assert.equal(gapOf(s, l)?.reason, 'Kein früheres Jahr zum Vergleich', l)
  assert.equal(gapOf(s, 'Kurs-Gewinn-Verhältnis')?.reason, 'negativer Gewinn')
  value(s, 'Rohmarge, letztes Geschäftsjahr')
})

test('fillKeyFigures: a cut-off before the newest 10-K is filed takes the report before it', () => {
  const s = sheet(firm(TAGS, { asOf: '2027-01-15' }))
  assert.ok(Math.abs(value(s, 'Umsatzwachstum zum Vorjahr') - 25) < 1e-9)
  assert.equal(value(s, 'Freier Cashflow (Mrd. USD), letztes Geschäftsjahr'), 21)
  assert.equal(s.facts[0].date, '2027-05-28')
  assert.ok(s.facts.some((f) => f.date === '2025-12-31'))
})

test('fillKeyFigures: a substitute or unclear SEC value is named in a note', () => {
  const { LongTermDebtNoncurrent, PaymentsOfDividends, ...rest } = TAGS
  const s = sheet(firm({ ...rest, LongTermDebt: LongTermDebtNoncurrent, PaymentsOfDividendsCommonStock: PaymentsOfDividends }))
  value(s, 'Finanzschulden (Mrd. USD), letztes Geschäftsjahr')
  assert.ok(s.notes.some((n) => n.startsWith('Finanzschulden') && n.includes('kurzfristige Teil')), s.notes.join('|'))
  assert.ok(s.notes.some((n) => n.startsWith('Ausschüttung an Aktionäre') && n.includes('nur Stammaktien')), s.notes.join('|'))
  // The way of the debt caveat the model left out (round 3b): both notes are printed under the report.
  for (const head of ['Finanzschulden', 'Ausschüttung an Aktionäre']) assert.ok(limitList(s)?.includes('- ' + head), String(limitList(s)))
  // Exact tags need no note but the P/E's way of counting.
  assert.deepEqual(sheet(firm(TAGS)).notes.filter((n) => !n.startsWith('Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr): zählt die zuletzt')), [])
})

test('fillKeyFigures: the P/E names its share count under the report, without digits; no P/E, no line', () => {
  // Rounds 3/3b: readers divided the price by the EPS (average diluted shares) and found another P/E (AAPL 37.6 for 37.14).
  const s = sheet(firm(TAGS))
  value(s, 'Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr)')
  const line = limitList(s)?.split('\n').find((l) => l.startsWith('- Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr): '))
  assert.ok(line?.includes('zuletzt gemeldeten Aktien') && line.includes('Gewinn je Aktie'), String(limitList(s)))
  assert.doesNotMatch(line!, /\d/)
  const loss = sheet(firm({ ...TAGS, NetIncomeLoss: bn(-1, 15) }))
  assert.equal(gapOf(loss, 'Kurs-Gewinn-Verhältnis')?.reason, 'negativer Gewinn')
  assert.equal(limitList(loss), null)
  // Review: where the sentence would be wrong or price ÷ EPS is off for another reason, there is no line.
  const { EarningsPerShareDiluted: _e, ...noEps } = TAGS
  for (const [why, s2] of [
    ['average shares as the substitute count', sheet(firm(TAGS), { ...cap, approx: true })],
    ['split after the share count', sheet(firm(TAGS), { ...cap, factor: 2 })],
    ['price in another currency', sheet(firm(TAGS), { ...cap, fx: { rate: 1.1, date: '2027-05-28', from: 'EUR' } })],
    ['no EPS on the sheet', sheet(firm(noEps))],
    // review: a split or a large issue between the annual report and a later cover count leaves factor 1
    ['share count far from the EPS\'s (split or issue after the report)', sheet(firm(TAGS), { ...cap, shares: 2.5e9 })],
    ['profit with outside shareholders\' part, EPS without', sheet(firm({ ...TAGS, NetIncomeLoss: bn(30, 15) }))],
    // only the price's minor unit matters here (the test firm reports in USD)
    ['price in a hundredth of the currency', sheet(firm(TAGS), cap, false, { ...d, currency: 'GBp' })]
  ] as const) {
    value(s2, 'Kurs-Gewinn-Verhältnis (letztes Geschäftsjahr)')
    assert.ok(!s2.notes.some((n) => n.includes('zuletzt gemeldeten Aktien')), why)
  }
  // the 10 % edge: share count × EPS 5 % off the profit keeps the line, 15 % off drops it, either way
  for (const [shares, line] of [[10.5e9, true], [9.5e9, true], [11.5e9, false], [8.5e9, false]] as const)
    assert.equal(sheet(firm(TAGS), { ...cap, shares }).notes.some((n) => n.includes('zuletzt gemeldeten Aktien')), line, String(shares))
  setLang('en')
  assert.match(String(limitList(sheet(firm(TAGS)))), /^- Price-earnings ratio \(last fiscal year\): counts the shares last reported/m)
})

test('fillKeyFigures: what cannot be computed is a gap, never left out', () => {
  const { NetCashProvidedByUsedInOperatingActivities, ...noCfo } = TAGS
  const a = sheet(firm(noCfo))
  for (const l of ['Freier Cashflow', 'Cashflow-Rendite', 'Ausschüttung zu freiem Cashflow']) assert.ok(gapOf(a, l), l)
  const { CashAndCashEquivalentsAtCarryingValue, ...noCash } = TAGS
  const b = sheet(firm(noCash))
  for (const l of ['Bargeld', 'Finanzschulden', 'Unternehmenswert zu Umsatz']) assert.ok(gapOf(b, l), l)
  assert.equal(gapOf(sheet(firm(TAGS, { sic: 6021 })), 'Ausschüttung zu freiem Cashflow')?.reason, 'nicht sinnvoll bei Finanzfirmen')
})
