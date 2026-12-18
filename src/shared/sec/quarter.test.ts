import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setLang } from '../i18n.ts'
import { isGap } from '../analysis/asof.ts'
import type { SecCompany } from '../../data/sec/company.ts'
import { normalize, type Fundamentals, type SecValue } from './normalize.ts'
import { quarterOf, type Quarter } from './quarter.ts'

setLang('de')
const load = (n: string): SecCompany => JSON.parse(readFileSync(join(import.meta.dirname, 'testdata', 'quarter', `${n}.json`), 'utf8'))
// Evening in New York, so the day after `filed` is unambiguous.
const at = (day: string) => Date.parse(`${day}T22:00:00Z`) / 1000
const fund = (c: SecCompany, asOf: number): Fundamentals => {
  const f = normalize(c, asOf)
  assert.ok(!isGap(f), JSON.stringify(f))
  return f
}
const ok = (v: unknown): Quarter => {
  assert.ok(!isGap(v), JSON.stringify(v))
  return v as Quarter
}
const run = (n: string, day: string): Quarter => {
  const c = load(n)
  return ok(quarterOf(c, fund(c, at(day)), at(day)))
}
const pair = (q: Quarter, k: keyof Quarter['values']) => [q.values[k]?.value, q.values[k]?.prior]

test('apple Q4: revenue derived, eps a gap', () => {
  const q = run('aapl', '2026-01-15')
  assert.equal(q.form, '10-K')
  assert.deepEqual(pair(q, 'revenue'), [102466000000, 94930000000])
  assert.equal(q.values.revenue?.how, 'derived')
  assert.deepEqual(pair(q, 'netIncome'), [27466000000, 14736000000])
  assert.deepEqual(pair(q, 'cfo'), [29728000000, 26811000000])
  assert.deepEqual(pair(q, 'capex'), [3242000000, 2908000000])
  assert.equal(q.values.epsDiluted, undefined)
  assert.equal(q.missing.epsDiluted, 'im Bericht nur für das Geschäftsjahr gemeldet')
})

test('eps: a reported quarter without its prior-year quarter says so', () => {
  const c = load('jpm') as { facts: any } & SecCompany
  const rows = c.facts['us-gaap'].EarningsPerShareDiluted.units['USD/shares']
  c.facts['us-gaap'].EarningsPerShareDiluted.units['USD/shares'] = rows.filter((x: any) => !(x.accn === '0001628280-26-069523' && x.end === '2025-09-30'))
  const q = ok(quarterOf(c, fund(c, at('2026-12-18')), at('2026-12-18')))
  assert.equal(q.values.epsDiluted, undefined)
  assert.equal(q.missing.epsDiluted, 'Vorjahresquartal nicht gemeldet')
})

test('apple without its third-quarter report: no half year passes as a quarter', () => {
  const c = load('aapl') as { facts: any } & SecCompany
  for (const t of Object.values<any>(c.facts['us-gaap'])) {
    for (const [u, rows] of Object.entries<any[]>(t.units)) t.units[u] = rows.filter((x) => x.accn !== '0000320193-25-000073')
  }
  // Every fourth-quarter figure needs the subtraction, so the whole block is a gap rather than a six-month "quarter".
  assert.deepEqual(quarterOf(c, fund(c, at('2026-01-15')), at('2026-01-15')), { what: 'Quartals-Rückblick', reason: 'Keine Quartalszahlen bei der SEC' })
})

test('apple before its 10-K: the third quarter', () => {
  // The 10-K was filed on 2025-10-31, so it counts only from the next day.
  const q = run('aapl', '2025-10-31')
  assert.equal(q.form, '10-Q')
  assert.equal(q.end, '2025-06-28')
  assert.equal(q.values.revenue?.how, 'reported')
})

test('amazon: no twelve-month figure is taken as cumulative', () => {
  const q = run('amzn', '2026-12-18')
  assert.deepEqual(pair(q, 'revenue'), [201944000000, 180169000000])
  assert.equal(q.values.revenue?.how, 'reported')
  assert.deepEqual(pair(q, 'cfo'), [42422000000, 35525000000])
  assert.equal(q.values.cfo?.how, 'reported')
  // Without the three-month column the nine months are cumulative, never the twelve months beside them.
  const c = load('amzn') as { facts: any } & SecCompany
  const cfo = c.facts['us-gaap'].NetCashProvidedByUsedInOperatingActivities.units
  cfo.USD = cfo.USD.filter((x: { start: string; accn: string }) => !(x.accn === q.accn && x.start.endsWith('-07-01')))
  const d = ok(quarterOf(c, fund(c, at('2026-12-18')), at('2026-12-18')))
  assert.deepEqual([d.values.cfo?.value, d.values.cfo?.prior, d.values.cfo?.how], [42422000000, 35525000000, 'derived'])
})

test('pepsi: sixteen-week year found by its start', () => {
  const q = run('pep', '2026-12-18')
  assert.deepEqual(pair(q, 'cfo'), [5585000000, 4472000000])
  assert.deepEqual(pair(q, 'capex'), [916000000, 992000000])
})

test('fedex: changed fiscal year gives reported figures and cash-flow gaps', () => {
  const q = run('fdx', '2026-12-18')
  assert.equal(q.values.revenue?.how, 'reported')
  assert.equal(q.values.cfo, undefined)
  assert.equal(q.missing.cfo, 'Vorbericht fehlt oder anderes Geschäftsjahr')
})

test('exxon: prior year from the comparative column', () => {
  // The new CIK has no 10-K yet, so normalize gives a gap; the year's tags come from a hand-built Fundamentals (ruling X1).
  const c = load('xom')
  const sv = (tag: string): SecValue => ({ value: 1, start: '2025-01-01', end: '2025-12-31', filed: '2026-02-01', form: '10-K', accn: 'x', tag, mark: 'exact' })
  const f: Fundamentals = {
    cik: c.cik, name: c.name, sic: c.sic, taxonomy: 'us-gaap', currency: 'USD', asOf: at('2026-12-18'), lastReport: null, lastAnnual: null,
    yearEnds: ['2025-12-31'], annual: { revenue: [sv('Revenues')], cfo: [sv('NetCashProvidedByUsedInOperatingActivities')] },
    balances: {}, latest: {}, notReported: {}
  }
  const q = ok(quarterOf(c, f, at('2026-12-18')))
  assert.deepEqual(pair(q, 'revenue'), [113164000000, 85294000000])
  assert.equal(q.values.revenue?.how, 'reported')
  assert.deepEqual(pair(q, 'cfo'), [25650000000, 14788000000])
  assert.equal(q.values.cfo?.how, 'derived')
  assert.equal(q.missing.netIncome, 'nicht gemeldet')
})

test('deere: a longer prior quarter', () => {
  const q = run('de', '2026-12-18')
  assert.equal(q.days, 91)
  assert.equal(q.priorDays, 98)
})

test('an amendment is never the newest report', () => {
  const c = load('aapl')
  const plain = ok(quarterOf(c, fund(c, at('2026-01-15')), at('2026-01-15')))
  const amended = structuredClone(c) as { facts: any } & SecCompany
  amended.facts['us-gaap'].NetIncomeLoss.units.USD.push({ start: '2025-09-28', end: '2025-12-27', val: 1, accn: '0000320193-26-999999', form: '10-Q/A', filed: '2026-01-10' })
  assert.deepEqual(ok(quarterOf(amended, fund(amended, at('2026-01-15')), at('2026-01-15'))), plain)
})

// Synthetic firm: the year under Revenues, the quarter only under the contract tag; net income in both.
const fake = (): SecCompany => {
  const row = (start: string, end: string, val: number, accn: string, form: string, filed: string) => ({ start, end, val, accn, form, filed })
  const year = [row('2024-01-01', '2024-12-31', 400, 'k', '10-K', '2025-02-10'), row('2023-01-01', '2023-12-31', 360, 'k', '10-K', '2025-02-10')]
  const quarter = [row('2025-01-01', '2025-03-31', 110, 'q', '10-Q', '2025-05-01'), row('2024-01-01', '2024-03-31', 100, 'q', '10-Q', '2025-05-01')]
  return {
    cik: '1', name: 'Fake', sic: 3571,
    facts: { 'us-gaap': {
      Assets: { units: { USD: [{ end: '2024-12-31', val: 900, accn: 'k', form: '10-K', filed: '2025-02-10' }] } },
      Revenues: { units: { USD: year } },
      RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: quarter } },
      NetIncomeLoss: { units: { USD: [...year, ...quarter] } }
    } }
  }
}

test('same tag as the year', () => {
  const c = fake()
  const q = ok(quarterOf(c, fund(c, at('2025-06-01')), at('2025-06-01')))
  assert.equal(q.values.revenue, undefined)
  assert.equal(q.missing.revenue, 'im Quartalsbericht anders gemeldet')
  assert.deepEqual(pair(q, 'netIncome'), [110, 100])
  assert.equal(q.days, 90)
})

test('too old and ifrs filer give a gap', () => {
  const c = fake()
  // 250 days after the quarter's end; the 10-K stays the newest annual report.
  const old = quarterOf(c, fund(c, at('2025-12-06')), at('2025-12-06'))
  assert.deepEqual(old, { what: 'Quartals-Rückblick', reason: 'Quartalszahlen zu alt' })
  const f = { ...fund(c, at('2025-06-01')), taxonomy: 'ifrs-full' as const }
  assert.deepEqual(quarterOf(c, f, at('2025-06-01')), { what: 'Quartals-Rückblick', reason: 'Keine Quartalszahlen bei der SEC' })
})

test('apple with the prior year restated in the newest 10-K: revenue is missing, the rest stays', () => {
  const c = load('aapl') as { facts: any } & SecCompany
  const base = run('aapl', '2026-01-15')
  const rows = c.facts['us-gaap'].RevenueFromContractWithCustomerExcludingAssessedTax.units.USD
  for (const x of rows) if (x.accn === '0000320193-24-000123' && x.end === '2024-09-28') x.val *= 1.02
  const q = ok(quarterOf(c, fund(c, at('2026-01-15')), at('2026-01-15')))
  assert.equal(q.values.revenue, undefined)
  assert.equal(q.missing.revenue, 'Vorjahr im Bericht neu berechnet')
  const { revenue, ...rest } = base.values
  assert.deepEqual(q.values, rest)
})

test('a sixteen-week first quarter is a reported quarter', () => {
  const c = load('jpm') as { facts: any } & SecCompany
  const base = run('jpm', '2026-12-18')
  const rows = c.facts['us-gaap'].EarningsPerShareDiluted.units['USD/shares']
  const cur = rows.find((x: any) => x.accn === base.accn && x.end === base.end && x.start && Date.parse(x.end) - Date.parse(x.start) < 100 * 864e5)
  cur.start = new Date(Date.parse(cur.end) - 111 * 864e5).toISOString().slice(0, 10)
  const q = ok(quarterOf(c, fund(c, at('2026-12-18')), at('2026-12-18')))
  assert.equal(q.values.epsDiluted?.how, 'reported')
})

test('jpm: revenue from the lender tag when the year matches', () => {
  const q = run('jpm', '2026-12-18')
  assert.equal(q.values.revenue?.tag, 'RevenuesNetOfInterestExpense')
  assert.equal(q.values.revenue?.how, 'reported')
  assert.equal(q.values.revenue?.meaning, 'im Quartalsbericht unter anderem Namen gemeldet, Jahreswert gleich')
  assert.equal(q.missing.revenue, undefined)
})

test('another tag with a different year value stays a gap', () => {
  const c = load('jpm') as { facts: any } & SecCompany
  const f = fund(c, at('2026-12-18'))
  const year = f.annual.revenue!.at(-1)!
  for (const x of c.facts['us-gaap'].RevenuesNetOfInterestExpense.units.USD) if (x.accn === year.accn && x.end === year.end) x.val += 1
  const q = ok(quarterOf(c, f, at('2026-12-18')))
  assert.equal(q.values.revenue, undefined)
  assert.equal(q.missing.revenue, 'im Quartalsbericht anders gemeldet')
})
