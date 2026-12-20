import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setLang } from '../i18n.ts'
import type { SecCompany } from '../../data/sec/company.ts'
import { normalize } from '../sec/normalize.ts'
import { quarterOf, type Quarter } from '../sec/quarter.ts'
import { isGap, type Gap } from './asof.ts'
import { newSheet, type Fact, type FactSheet } from './facts.ts'
import { fillQuarter } from './quarter.ts'

setLang('de')
const at = (day: string) => Date.parse(`${day}T22:00:00Z`) / 1000
const sheetOf = (name: string, day: string, short = false, tweak?: (q: Quarter) => void): FactSheet => {
  const c: SecCompany = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'sec', 'testdata', 'quarter', `${name}.json`), 'utf8'))
  const f = normalize(c, at(day))
  assert.ok(!isGap(f))
  const q = quarterOf(c, f, at(day))
  if (!isGap(q)) tweak?.(q)
  const s = newSheet('balance', ['X'], at(day), 'de')
  fillQuarter(s, f, q, { short })
  return s
}
const fact = (s: FactSheet, label: string): Fact => {
  const x = s.facts.find((y) => y.label === label)
  assert.ok(x, `no fact "${label}": ${s.facts.map((y) => y.label).join(' | ')}`)
  return x
}
const CHANGE = (l: string) => `${l}, Veränderung gegenüber dem Vorjahresquartal`
const BN = (l: string) => `${l}, Veränderung gegenüber dem Vorjahresquartal (Mrd. USD)`
const PP = (l: string) => `${l}, Veränderung gegenüber dem Vorjahresquartal (Prozentpunkte)`
const EPS = 'Gewinn je Aktie (verwässert)'
const REV_LAST = 'Umsatz (Mrd. USD), letztes Quartal'
const REV_PRIOR = 'Umsatz (Mrd. USD), Vorjahresquartal'
const gapOf = (s: FactSheet, what: string) => s.gaps.filter((g) => g.what === what)

test('long: apple Q4', () => {
  const s = sheetOf('aapl', '2026-01-15')
  assert.ok(Math.abs(fact(s, CHANGE('Umsatz')).value - 7.94) < 0.01)
  assert.ok(Math.abs(fact(s, 'Nettomarge, letztes Quartal').value - 26.8) < 0.1)
  assert.ok(Math.abs(fact(s, 'Nettomarge, Vorjahresquartal').value - 15.5) < 0.1)
  assert.equal(fact(s, 'Nettomarge, letztes Quartal').date, '2025-09-27')
  assert.equal(fact(s, 'Nettomarge, Vorjahresquartal').date, '2024-09-28')
  assert.match(fact(s, 'Nettomarge, letztes Quartal').source, /^SEC \(10-K vom \d{4}-\d\d-\d\d\)$/)
  // One gap for earnings per share, not one per column.
  assert.deepEqual(s.gaps, [{ what: 'Gewinn je Aktie (verwässert)', reason: 'im Bericht nur für das Geschäftsjahr gemeldet' }])
  const note = s.notes.filter((n) => n.includes('aufgelaufenen Werten'))
  assert.equal(note.length, 1)
  assert.match(note[0], /Umsatz/)
  assert.match(note[0], /Cashflow aus dem laufenden Geschäft/)
  // Our own labels carry no digits.
  assert.ok(s.facts.every((x) => !/\d/.test(x.label)), s.facts.map((x) => x.label).join('|'))
})

test('short: revenue and earnings per share with both quarters, at most nine facts', () => {
  const s = sheetOf('aapl', '2026-01-15', true)
  assert.deepEqual(s.facts.map((x) => x.label), [REV_LAST, REV_PRIOR, CHANGE('Umsatz'), 'Operative Marge, letztes Quartal', PP('Operative Marge'), BN('Freier Cashflow')])
  // Q4: earnings per share stays one gap, no amounts.
  assert.deepEqual(gapOf(s, EPS), [{ what: EPS, reason: 'im Bericht nur für das Geschäftsjahr gemeldet' }])
  // The same values as the long review.
  const long = sheetOf('aapl', '2026-01-15')
  for (const l of [REV_LAST, REV_PRIOR]) assert.equal(fact(s, l).value, fact(long, l).value)
  // An ordinary quarter: earnings per share with both amounts, the same as the long review.
  const pep = sheetOf('pep', '2026-12-18', true)
  const pepLong = sheetOf('pep', '2026-12-18')
  for (const l of [`${EPS}, letztes Quartal`, `${EPS}, Vorjahresquartal`, CHANGE(EPS)]) assert.equal(fact(pep, l).value, fact(pepLong, l).value)
  assert.ok(pep.facts.length <= 9)
  const bank = sheetOf('jpm', '2026-12-18', true)
  assert.ok(bank.facts.length <= 9)
})

test('qualcomm: loss now, profit before; margins stay', () => {
  const s = sheetOf('qcom', '2026-01-15')
  assert.ok(fact(s, 'Nettomarge, letztes Quartal').value < 0)
  assert.ok(fact(s, 'Nettomarge, Vorjahresquartal').value > 0)
  assert.ok(fact(s, PP('Nettomarge')).value < 0)
  assert.ok(!s.gaps.some((g) => g.reason === 'Vorjahreswert nicht positiv'))
})

test('no revenue in one quarter: margins a gap, cash flow stays', () => {
  const s = sheetOf('aapl', '2026-01-15', false, (q) => { q.values.revenue = { ...q.values.revenue!, value: 0 } })
  for (const l of ['Rohmarge', 'Operative Marge', 'Nettomarge']) assert.deepEqual(gapOf(s, l), [{ what: l, reason: 'Kein Umsatz' }])
  assert.ok(!s.facts.some((x) => x.label.startsWith('Nettomarge')))
  assert.ok(fact(s, 'Umsatz (Mrd. USD), letztes Quartal').value === 0)
  assert.ok(s.facts.some((x) => x.label.startsWith('Cashflow aus dem laufenden Geschäft')))
  // A prior value of zero is no base for a percentage.
  const z = sheetOf('aapl', '2026-01-15', false, (q) => { q.values.revenue = { ...q.values.revenue!, prior: 0 } })
  assert.deepEqual(gapOf(z, 'Umsatz, Veränderung'), [{ what: 'Umsatz, Veränderung', reason: 'Vorjahreswert nicht positiv' }])
})

test('a bank: net margin and cash flow, one gap for the rest', () => {
  // JPM reports the quarter's revenue under another tag than the year; the 10-K gives the same year value under it, so it is read.
  const s = sheetOf('jpm', '2026-12-18')
  assert.deepEqual(gapOf(s, 'Rohmarge, Operative Marge, Freier Cashflow'), [
    { what: 'Rohmarge, Operative Marge, Freier Cashflow', reason: 'nicht sinnvoll bei Finanzfirmen' }
  ])
  assert.deepEqual(gapOf(s, 'Nettomarge'), [])
  assert.ok(fact(s, 'Nettomarge, letztes Quartal').value > 0)
  assert.ok(s.notes.includes('Umsatz: ersatzweise: im Quartalsbericht unter anderem Namen gemeldet, Jahreswert gleich'), s.notes.join('|'))
  assert.ok(fact(s, CHANGE('Gewinn je Aktie (verwässert)')).value > 0)
  assert.deepEqual(gapOf(s, 'Umsatz'), [])
  assert.ok(fact(s, 'Cashflow aus dem laufenden Geschäft (Mrd. USD), Vorjahresquartal').value < 0)
  // The prior year's cash flow was negative: the change is a difference in billions, no gap.
  const cfo = (w: string) => fact(s, `Cashflow aus dem laufenden Geschäft (Mrd. USD), ${w}`).value
  assert.ok(Math.abs(fact(s, BN('Cashflow aus dem laufenden Geschäft')).value - (cfo('letztes Quartal') - cfo('Vorjahresquartal'))) < 0.01)
  assert.deepEqual(gapOf(s, 'Cashflow aus dem laufenden Geschäft, Veränderung'), [])
  assert.ok(!s.facts.some((x) => x.label.startsWith('Freier Cashflow')))
})

test('a bank with revenue: net margin shown, short keeps net margin and cash flow', () => {
  const rev = (q: Quarter) => { q.values.revenue = { value: 100e9, prior: 90e9, how: 'reported', tag: 'Revenues', mark: 'exact' } }
  const s = sheetOf('jpm', '2026-12-18', false, rev)
  assert.ok(fact(s, 'Nettomarge, letztes Quartal').value > 0)
  const short = sheetOf('jpm', '2026-12-18', true, rev)
  assert.deepEqual(short.facts.map((x) => x.label), [REV_LAST, REV_PRIOR, CHANGE('Umsatz'), 'Nettomarge, letztes Quartal', PP('Nettomarge'), `${EPS}, letztes Quartal`, `${EPS}, Vorjahresquartal`, CHANGE(EPS), BN('Cashflow aus dem laufenden Geschäft')])
  assert.equal(fact(short, REV_LAST).value, 100)
  assert.equal(fact(short, REV_PRIOR).value, 90)
  assert.equal(fact(short, `${EPS}, letztes Quartal`).value, fact(s, `${EPS}, letztes Quartal`).value)
})

test('amazon: free cash flow change is a difference in billions, revenue stays percent', () => {
  const s = sheetOf('amzn', '2026-12-18')
  const v = (w: string) => fact(s, `Freier Cashflow (Mrd. USD), ${w}`).value
  assert.ok(Math.abs(fact(s, BN('Freier Cashflow')).value - (v('letztes Quartal') - v('Vorjahresquartal'))) < 0.01)
  assert.ok(!s.facts.some((x) => x.label === CHANGE('Freier Cashflow')))
  assert.deepEqual(gapOf(s, 'Freier Cashflow, Veränderung'), [])
  assert.equal(fact(s, CHANGE('Umsatz')).unit, 'pct')
})

test('a margin with a missing numerator names it', () => {
  const s = sheetOf('aapl', '2026-01-15', false, (q) => { delete q.values.netIncome })
  assert.deepEqual(gapOf(s, 'Nettomarge'), [{ what: 'Nettomarge', reason: 'Bestandteil fehlt: Nettogewinn' }])
  const both = sheetOf('aapl', '2026-01-15', false, (q) => { delete q.values.netIncome; delete q.values.revenue })
  assert.deepEqual(gapOf(both, 'Nettomarge'), [{ what: 'Nettomarge', reason: 'Bestandteil fehlt: Umsatz, Nettogewinn' }])
})

test('free cash flow of parts read on different routes says so', () => {
  const s = sheetOf('pep', '2026-12-18', false, (q) => { q.values.cfo!.how = 'derived'; q.values.capex!.how = 'reported' })
  assert.deepEqual(gapOf(s, 'Freier Cashflow'), [{ what: 'Freier Cashflow', reason: 'Bestandteile unterschiedlich ermittelt' }])
})

test('deere: longer prior quarter note', () => {
  const s = sheetOf('de', '2026-12-18')
  assert.ok(s.notes.includes('Das Quartal ist kürzer als das Vorjahresquartal'))
  assert.equal(fact(s, 'Operative Marge, Vorjahresquartal').date, '2025-11-02')
  assert.ok(s.notes.some((n) => n.startsWith('Operative Marge: zusammengesetzt')))
  assert.deepEqual(gapOf(s, 'Rohmarge'), [{ what: 'Rohmarge', reason: 'Bestandteil fehlt: Umsatzkosten' }])
})

test('a gap quarter puts only the gap', () => {
  const s = newSheet('balance', ['X'], at('2026-01-15'), 'de')
  const gap = { what: 'Quartals-Rückblick', reason: 'Keine Quartalszahlen bei der SEC' }
  fillQuarter(s, { sic: 3571 } as never, gap, {})
  assert.deepEqual(s.gaps, [gap])
  assert.deepEqual([s.facts, s.notes], [[], []])
})

const reasonsOf = (reasons: string[] | Gap, short = false): FactSheet => {
  const c: SecCompany = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'sec', 'testdata', 'quarter', 'aapl.json'), 'utf8'))
  const f = normalize(c, at('2026-01-15'))
  assert.ok(!isGap(f))
  const s = newSheet('balance', ['X'], at('2026-01-15'), 'de')
  fillQuarter(s, f, quarterOf(c, f, at('2026-01-15')), { short, reasons })
  return s
}

test('reasons go into an excerpt, short is cut at whole sentences', () => {
  const sentence = 'Net sales rose because of higher iPhone demand. '
  const reasons = Array.from({ length: 100 }, () => sentence.trim())
  const long = reasonsOf(reasons).reading!
  assert.equal(long.length, 1)
  assert.equal(long[0].title, 'Begründungen aus dem Lagebericht')
  assert.match(long[0].source, /^SEC \(10-K vom \d{4}-\d\d-\d\d\)$/)
  assert.ok(long[0].text.length <= 4000 && long[0].text.endsWith('demand.'), long[0].text.slice(-20))
  const short = reasonsOf(reasons, true).reading![0].text
  assert.ok(short.length <= 1500 && short.endsWith('demand.') && short.length > 1400)
  assert.equal(reasonsOf(['x'.repeat(2000)], true).reading![0].text.length, 1500)
})

test('a reasons gap stands on the sheet; no reasons, nothing', () => {
  const gap = { what: 'Begründungen aus dem Lagebericht', reason: 'nicht lesbar' }
  const s = reasonsOf(gap)
  assert.ok(s.gaps.some((g) => g.what === gap.what && g.reason === gap.reason))
  assert.equal(s.reading, undefined)
  assert.equal(reasonsOf([]).reading, undefined)
})
