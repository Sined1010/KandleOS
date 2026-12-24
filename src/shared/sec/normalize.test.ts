import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setLang } from '../i18n.ts'
import { isGap } from '../analysis/asof.ts'
import type { SecCompany } from '../../data/sec/company.ts'
import { atYear, CONCEPT_TAGS, isFinance, knownAt, normalize, readFacts, type Fundamentals } from './normalize.ts'
import { conceptTags } from './concepts.ts'

const load = (n: string): SecCompany => JSON.parse(readFileSync(join(import.meta.dirname, 'testdata', `${n}.json`), 'utf8'))
const at = (day: string) => Date.parse(`${day}T12:00:00Z`) / 1000
const ok = (v: unknown): Fundamentals => {
  assert.ok(!isGap(v), JSON.stringify(v))
  return v as Fundamentals
}

test('knownAt counts a value from the day after it was filed, on New York time', () => {
  assert.equal(knownAt('2026-11-03', Date.parse('2026-11-03T15:00:00-05:00') / 1000), false)
  assert.equal(knownAt('2026-11-03', Date.parse('2026-11-04T00:30:00-05:00') / 1000), true)
})

test('NVDA: revenue under two tag names, one value per year end', () => {
  const f = ok(normalize(load('nvda'), at('2026-06-01')))
  const rev = f.annual.revenue ?? []
  assert.ok(rev.some((v) => v.end.startsWith('2021')))
  assert.ok(rev.some((v) => v.end >= '2026-01'))
  assert.equal(new Set(rev.map((v) => v.end)).size, rev.length)
  assert.equal(f.currency, 'USD')
})

test('AAPL: a restated value counts only from the day after its filing', () => {
  const before = ok(normalize(load('aapl'), at('2010-01-01')))
  assert.equal(before.annual.netIncome?.find((v) => v.end === '2008-09-27')?.value, 4834000000)
  const after = ok(normalize(load('aapl'), at('2010-02-01')))
  assert.equal(after.annual.netIncome?.find((v) => v.end === '2008-09-27')?.value, 6119000000)
})

test('AAPL: balances line up with the year ends, prior comes from the same report, no accrued quarters', () => {
  const f = ok(normalize(load('aapl'), at('2011-03-01')))
  assert.ok(f.yearEnds.length >= 2)
  for (const e of f.yearEnds) assert.ok(f.balances.assets?.some((v) => v.end === e), e)
  assert.equal(atYear(f, 'assets', f.yearEnds.at(-2) as string)?.end, f.yearEnds.at(-2))
  const d = f.annual.dilutedShares?.at(-1)
  assert.ok(d && d.prior !== undefined && d.prior > 0)
  const last = d.accn
  assert.equal(last, f.annual.netIncome?.at(-1)?.accn)
  for (const v of Object.values(f.annual).flat()) {
    const days = (Date.parse(v!.end) - Date.parse(v!.start as string)) / 86400000
    assert.ok(days >= 350 && days <= 380, `${v!.tag} ${v!.start}..${v!.end}`)
  }
})

test('MSFT: SG&A is composed, depreciation is a substitute', () => {
  const f = ok(normalize(load('msft'), at('2026-09-01')))
  assert.equal(f.annual.sga?.at(-1)?.mark, 'composed')
  const da = f.annual.da?.at(-1)
  assert.equal(da?.mark, 'substitute')
  assert.equal(da?.meaning, 'nur Abschreibung')
})

test('KO: liabilities are total minus equity, composed', () => {
  const f = ok(normalize(load('ko'), at('2026-06-01')))
  const l = f.balances.liabilities?.at(-1)
  assert.equal(l?.mark, 'composed')
  const a = f.balances.assets?.at(-1)?.value as number
  assert.ok((l?.value as number) > 0 && (l?.value as number) < a)
})

test('PLTR: no stale debt (an old debt value is not carried on), debt-free at the newest year end, share count from the diluted average', () => {
  const f = ok(normalize(load('pltr'), at('2026-06-01')))
  assert.ok(f.lastReport)
  assert.equal(f.balances.longTermDebt?.find((v) => v.end === '2023-12-31'), undefined) // InterestExpense 3.47 M in FY2023
  assert.deepEqual([f.balances.longTermDebt?.at(-1)?.value, f.balances.longTermDebt?.at(-1)?.mark], [0, 'composed'])
  assert.equal(f.latest.shares?.mark, 'substitute')
  assert.equal(f.latest.shares?.tag, 'WeightedAverageNumberOfDilutedSharesOutstanding')
})

test('an IFRS firm without annual Assets is a gap like any firm without figures', () => {
  setLang('de')
  assert.deepEqual(normalize(load('sap'), at('2026-06-01')), { what: 'Firmendaten', reason: 'Keine Jahreszahlen bei der SEC' })
  setLang('en')
})

const outflows = ['capex', 'dividendsPaid', 'buybacks'] as const

test('ifrs-full firm (SAP): EUR, annual only, 20-F as lastAnnual.form', () => {
  const f = ok(normalize(load('sap-ifrs'), at('2026-06-01')))
  assert.equal(f.taxonomy, 'ifrs-full')
  assert.equal(f.currency, 'EUR')
  assert.deepEqual(f.lastAnnual, { end: '2025-12-31', filed: '2026-02-26', form: '20-F' })
  const rev = f.annual.revenue?.at(-1)
  assert.deepEqual([rev?.tag, rev?.value, rev?.end], ['Revenue', 36800000000, '2025-12-31'])
  const ni = f.annual.netIncome?.at(-1)
  assert.deepEqual([ni?.tag, ni?.value, ni?.mark], ['ProfitLossAttributableToOwnersOfParent', 7161000000, 'exact'])
  assert.deepEqual([f.latest.assets?.tag, f.latest.assets?.value], ['Assets', 70362000000])
  // the stray USD balance of 2017 is not read as a euro figure
  assert.equal(atYear(f, 'assets', '2017-12-31')?.value, 42484000000)
  assert.ok(f.balances.assets?.every((v) => v.form === '20-F'))
  assert.equal(f.latest.shares?.value, 1228504232)
  // IFRS filers report cash outflows as positive amounts, as us-gaap does
  for (const c of outflows) assert.ok(f.annual[c]?.length && f.annual[c]!.every((v) => v.value > 0), c)
})

test('two units in one filing (TSMC): the unit with more history wins', () => {
  const c = load('tsm')
  const f = ok(normalize(c, at('2026-06-01')))
  assert.equal(f.taxonomy, 'ifrs-full')
  assert.equal(f.currency, 'TWD')
  assert.equal(f.annual.revenue?.at(-1)?.value, 2894307700000)
  assert.equal(f.lastAnnual?.form, '20-F')
  // every value is the TWD fact of its tag, period and filing, never the USD one
  const ifrs = (c.facts as Record<string, Record<string, { units: Record<string, { end: string; accn: string; val: number }[]> }>>)['ifrs-full']
  const values = [...Object.values(f.annual), ...Object.values(f.balances)].flat().filter((v) => v!.mark !== 'composed')
  assert.ok(values.length > 20)
  for (const v of values) {
    const twd = ifrs[v!.tag].units.TWD.find((x) => x.end === v!.end && x.accn === v!.accn)
    assert.equal(twd?.val, v!.value, `${v!.tag} ${v!.end}`)
  }
  for (const k of outflows.filter((k) => k !== 'buybacks')) assert.ok(f.annual[k]?.every((v) => v.value > 0), k)
})

// Synthetic firm with any taxonomies; Assets rows are annual balance sheets unless the form says otherwise.
const tx = (facts: Record<string, Record<string, Record<string, unknown[]>>>): SecCompany => ({
  cik: '1', name: 'X', sic: 3571,
  facts: Object.fromEntries(Object.entries(facts).map(([t, tags]) => [t, Object.fromEntries(Object.entries(tags).map(([k, units]) => [k, { units }]))]))
})

test('a currency change: the newest annual Assets decides', () => {
  const rows = (years: number[], val: number) => years.map((y) => bs(`${y}-12-31`, val, `${y + 1}-03-01`, '20-F'))
  const assets = { EUR: rows([2019, 2020, 2021, 2022], 100), USD: rows([2023, 2024], 200) }
  const f = ok(normalize(tx({ 'ifrs-full': { Assets: assets, Revenue: { EUR: [yr('2024-12-31', 5, '2025-03-01')], USD: [yr('2024-12-31', 6, '2025-03-01')] } } }), at('2025-06-01')))
  assert.equal(f.currency, 'USD')
  assert.deepEqual(f.yearEnds, ['2023-12-31', '2024-12-31'])
  assert.equal(f.annual.revenue?.at(-1)?.value, 6)
  // before the first USD report EUR was the currency
  assert.equal(ok(normalize(tx({ 'ifrs-full': { Assets: assets } }), at('2023-06-01'))).currency, 'EUR')
})

test('taxonomy switch: only the newest taxonomy is read, years are never mixed', () => {
  const rows = (years: number[], form: string) => years.map((y) => bs(`${y}-12-31`, y, `${y + 1}-03-01`, form))
  const c = tx({
    'us-gaap': { Assets: { USD: rows([2018, 2019, 2020, 2021], '20-F') }, Revenues: { USD: [yr('2020-12-31', 7, '2021-03-01'), yr('2021-12-31', 8, '2022-03-01')] } },
    'ifrs-full': { Assets: { USD: rows([2022, 2023], '20-F') }, Revenue: { USD: [yr('2023-12-31', 9, '2024-03-01')] } },
    dei: { EntityCommonStockSharesOutstanding: { shares: [{ end: '2024-02-15', val: 3, accn: 'c', form: '20-F', filed: '2024-03-01' }] } }
  })
  const f = ok(normalize(c, at('2024-06-01')))
  assert.equal(f.taxonomy, 'ifrs-full')
  assert.deepEqual(f.yearEnds, ['2022-12-31', '2023-12-31'])
  assert.deepEqual(f.annual.revenue?.map((v) => v.tag), ['Revenue'])
  assert.equal(f.latest.shares?.value, 3)
  // before the first IFRS report the firm is read in us-gaap
  const old = ok(normalize(c, at('2022-06-01')))
  assert.equal(old.taxonomy, 'us-gaap')
  assert.deepEqual(old.yearEnds, ['2018-12-31', '2019-12-31', '2020-12-31', '2021-12-31'])
  assert.deepEqual(old.annual.revenue?.map((v) => v.value), [7, 8])
})

test('a us-gaap firm is unchanged', () => {
  setLang('de')
  // Digests of the normalize output before stage 2-2, without the two new fields and without yoy (stage 2-3b).
  const want: [string, string, string][] = [
    ['aapl', '2011-03-01', 'e26d6ea773022b9f'], ['aapl', '2010-01-01', '4d6a0ec006469a58'], ['ko', '2026-06-01', '715549d12474ecb3'],
    ['msft', '2026-09-01', '03dc10fbbc7d6a93'], ['nvda', '2026-06-01', '69ec98cbca31b348'], ['pltr', '2026-06-01', '82fbf2e927b58911']
  ]
  for (const [n, day, digest] of want) {
    const f = ok(normalize(load(n), at(day)))
    assert.equal(f.taxonomy, 'us-gaap')
    assert.equal(f.lastAnnual?.form, '10-K', n)
    // spreading keeps the key order, so the digest compares like for like
    const old: Partial<Fundamentals> = { ...f, lastAnnual: { end: f.lastAnnual!.end, filed: f.lastAnnual!.filed } as Fundamentals['lastAnnual'] }
    delete old.taxonomy
    assert.equal(createHash('sha256').update(JSON.stringify(old, (k, v) => (k === 'yoy' ? undefined : v))).digest('hex').slice(0, 16), digest, `${n} ${day}`)
  }
  setLang('en')
})

test('foreign input: bad numbers and dates are skipped', () => {
  const u = (arr: unknown[]) => ({ units: { USD: arr } })
  const row = (end: unknown, val: unknown, extra = {}) => ({ end, val, accn: 'a', form: '10-K', filed: '2020-03-01', ...extra })
  const f = ok(normalize({
    cik: '1', name: 'X', sic: 7372,
    facts: { 'us-gaap': { Assets: u([row('2019-12-31', 5), row('2018-12-31', '7'), row('2017-12-31', NaN), row('Dec 2016', 3), row('2016-12-31', Infinity)]) } }
  }, at('2021-01-01')))
  assert.deepEqual(f.balances.assets?.map((v) => v.end), ['2019-12-31'])
  assert.ok(isGap(normalize({ cik: '1', name: 'X', sic: null, facts: null }, at('2021-01-01'))))
})

test('isFinance covers SIC 6000-6799', () => {
  assert.equal(isFinance(6798), true)
  assert.equal(isFinance(7372), false)
  assert.equal(isFinance(null), false)
})

test('CONCEPT_TAGS lists the tags of composed concepts too', () => {
  assert.ok(CONCEPT_TAGS.has('RevenuesNetOfInterestExpense'))
  assert.ok(CONCEPT_TAGS.has('SellingAndMarketingExpense') && CONCEPT_TAGS.has('LiabilitiesAndStockholdersEquity'))
})

// Synthetic firm: balance sheets for 2023 and 2024 from 10-Ks, 2025-03 quarter repeating nothing; extras per test.
const fx = (tags: Record<string, unknown[]>, unit = 'USD'): SecCompany => ({
  cik: '1', name: 'X', sic: 3571,
  facts: {
    'us-gaap': Object.fromEntries(Object.entries(tags).filter(([k]) => k !== 'EntityCommonStockSharesOutstanding').map(([k, a]) => [k, { units: { [k.includes('Shares') ? 'shares' : unit]: a } }])),
    dei: tags.EntityCommonStockSharesOutstanding ? { EntityCommonStockSharesOutstanding: { units: { shares: tags.EntityCommonStockSharesOutstanding } } } : {}
  }
})
const bs = (end: string, val: number, filed: string, form = '10-K') => ({ end, val, accn: `a-${filed}`, form, filed })
const yr = (end: string, val: number, filed: string) => ({ start: `${+end.slice(0, 4) - 1}-${end.slice(5)}`, end, val, accn: `a-${filed}`, form: '10-K', filed })
const base = {
  Assets: [bs('2023-12-31', 100, '2024-03-01'), bs('2024-12-31', 120, '2025-03-01'), bs('2024-12-31', 120, '2025-05-01', '10-Q')]
}

test('PLTR: the newest fiscal year stays after a 10-Q repeated its balance sheet', () => {
  const f = ok(normalize(load('pltr'), at('2026-06-01')))
  assert.equal(f.yearEnds.at(-1), '2025-12-31')
  assert.equal(f.annual.revenue?.at(-1)?.value, 4475446000)
  assert.equal(f.latest.shares?.value, 2565197000)
})

// fx puts every tag under USD (or shares); dividends per share need their own unit, so this builds the tag by hand.
const withDps = (tags: Record<string, { u: string; a: unknown[] }>): SecCompany => {
  const c = fx(base)
  const g = (c.facts as any)['us-gaap']
  for (const [k, { u, a }] of Object.entries(tags)) g[k] = g[k] ? { units: { ...g[k].units, [u]: a } } : { units: { [u]: a } }
  return c
}

test('dividend per share takes only <currency>/shares', () => {
  const c = withDps({ CommonStockDividendsPerShareDeclared: { u: 'pure', a: [yr('2024-12-31', 9, '2025-03-01')] } })
  const g = (c.facts as any)['us-gaap']
  g.CommonStockDividendsPerShareDeclared.units.EUR = [yr('2024-12-31', 9, '2025-03-01')]
  g.CommonStockDividendsPerShareDeclared.units['USD/shares'] = [yr('2024-12-31', 1.06, '2025-03-01'), yr('2023-12-31', 1.02, '2025-03-01')]
  const f = ok(normalize(c, at('2025-06-01')))
  const v = f.annual.dividendPerShare?.find((x) => x.end === '2024-12-31')
  assert.equal(v?.value, 1.06)
  assert.equal(v?.prior, 1.02)
})

test('dividend per share falls back to the cash-paid tag; quarterly declared values do not count', () => {
  const q = { start: '2024-10-01', end: '2024-12-31', val: 0.5, accn: 'q', form: '10-K', filed: '2025-03-01' }
  const f = ok(normalize(withDps({
    CommonStockDividendsPerShareDeclared: { u: 'USD/shares', a: [q] },
    CommonStockDividendsPerShareCashPaid: { u: 'USD/shares', a: [yr('2024-12-31', 2, '2025-03-01')] }
  }), at('2025-06-01')))
  const v = f.annual.dividendPerShare?.find((x) => x.end === '2024-12-31')
  assert.equal(v?.value, 2)
  assert.equal(v?.tag, 'CommonStockDividendsPerShareCashPaid')
})

test('the newer report wins between declared and paid after a split', () => {
  const f = ok(normalize(withDps({
    CommonStockDividendsPerShareCashPaid: { u: 'USD/shares', a: [yr('2024-12-31', 0.16, '2024-02-21')] },
    CommonStockDividendsPerShareDeclared: { u: 'USD/shares', a: [yr('2024-12-31', 0.016, '2026-02-25')] }
  }), at('2026-06-01')))
  assert.equal(f.annual.dividendPerShare?.find((x) => x.end === '2024-12-31')?.value, 0.016)
})

test('a year-long figure counts only from a report that is meant to carry it', () => {
  const from = (form: string, end: string, val: number, filed: string) => ({ ...yr(end, val, filed), form })
  const f = (extra: Record<string, unknown[]>) => ok(normalize(fx({ ...base, ...extra }), at('2025-06-01')))
  const ni = (rows: unknown[]) => f({ NetIncomeLoss: rows }).annual.netIncome?.map((v) => [v.end, v.value, v.form, v.prior])
  const own = [yr('2023-12-31', 7e9, '2025-03-01'), yr('2024-12-31', 8.852e9, '2025-03-01')]
  // Schwab: the proxy statement repeats both years in thousands, without the scale.
  const proxy = (form: string) => [from(form, '2023-12-31', 7e6, '2025-04-06'), from(form, '2024-12-31', 8.852e6, '2025-04-06')]
  const right = [['2023-12-31', 7e9, '10-K', undefined], ['2024-12-31', 8.852e9, '10-K', 7e9]]
  for (const form of ['DEF 14A', 'PRE 14A', '10-Q', '10-Q/A']) {
    assert.deepEqual(ni([...own, ...proxy(form)]), right, form)
    assert.equal(ni(proxy(form)), undefined, form)
  }
  // A recast in an 8-K (or a 6-K abroad) still replaces the older report.
  for (const form of ['8-K', '6-K', '10-K/A']) assert.equal(ni([...own, from(form, '2024-12-31', 9e9, '2025-04-06')])?.at(-1)?.[1], 9e9, form)
  // A composed figure never takes a part from such a report either.
  const pre = 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest'
  assert.equal(f({ [pre]: [from('10-Q', '2024-12-31', 90, '2025-05-01')], InterestExpense: [from('10-Q', '2024-12-31', 10, '2025-05-01')] }).annual.operatingIncome, undefined)
  // Values of one day stay, whatever the form.
  assert.equal(f({ StockholdersEquity: [bs('2024-12-31', 50, '2025-05-01', '10-Q')] }).latest.equity?.value, 50)
})

// Revenue of the years 2023 and 2024 of a firm with this SIC; each value [2023, 2024] from one 10-K.
const revenueOf = (sic: number, tags: Record<string, (number | null)[]>) => {
  const rows = Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, v.flatMap((x, i) => (x === null ? [] : [yr(`${2023 + i}-12-31`, x, '2025-03-01')]))]))
  return ok(normalize({ ...fx({ ...base, ...rows }), sic }, at('2025-06-01'))).annual.revenue?.map((v) => [v.end.slice(0, 4), v.value, v.tag])
}
const CONTRACT = 'RevenueFromContractWithCustomerExcludingAssessedTax'
const NET = 'RevenuesNetOfInterestExpense'

test('revenue of a lender or insurer: the total or nothing, never the contract part', () => {
  // M&T, Huntington: only the fees. Not the older sales tags either.
  for (const tag of [CONTRACT, 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet']) assert.equal(revenueOf(6022, { [tag]: [1.5, 1.7] }), undefined, tag)
  // American Express, Goldman (a broker): the total stands under its own tag.
  for (const sic of [6199, 6211]) assert.deepEqual(revenueOf(sic, { [NET]: [53.5, 58.3], [CONTRACT]: [38.8, 41.3] }), [['2023', 53.5, NET], ['2024', 58.3, NET]], String(sic))
  // Revenues goes first, year by year.
  assert.deepEqual(revenueOf(6021, { Revenues: [85.1, null], [NET]: [85, 83.7] }), [['2023', 85.1, 'Revenues'], ['2024', 83.7, NET]])
  // Also when the other tag was filed later.
  const late = ok(normalize({ ...fx({ ...base, Revenues: [yr('2024-12-31', 9, '2025-03-01')], [NET]: [yr('2024-12-31', 8, '2025-04-01')] }), sic: 6021 }, at('2025-06-01')))
  assert.equal(late.annual.revenue?.at(-1)?.value, 9)
  // An insurer's total beside its contract part.
  assert.deepEqual(revenueOf(6311, { Revenues: [71, 77.1], [CONTRACT]: [2.3, 2.4] }), [['2023', 71, 'Revenues'], ['2024', 77.1, 'Revenues']])
})

test('revenue of a lender or insurer smaller than its contract part is only a part itself', () => {
  // Equal is fine (PNC).
  assert.deepEqual(revenueOf(6021, { Revenues: [17.9, 12.8], [CONTRACT]: [17.9, 20.4] }), [['2023', 17.9, 'Revenues']])
  // No way out to the other tag for that year.
  assert.deepEqual(revenueOf(6311, { Revenues: [18, 12.8], [NET]: [18, 21], [CONTRACT]: [17, 20.4] }), [['2023', 18, 'Revenues']])
})

test('revenue of an exchange, asset manager or REIT: its total may stand under the contract tag', () => {
  // Nasdaq, Host, Equinix in recent years; the older sales tag too.
  for (const tag of [CONTRACT, 'SalesRevenueNet']) assert.deepEqual(revenueOf(6200, { [tag]: [1.5, 1.7] }), [['2023', 1.5, tag], ['2024', 1.7, tag]], tag)
  // BlackRock 2024: 20.4, not the part of 12.8; a smaller contract figure never replaces the total (Berkshire-like).
  assert.deepEqual(revenueOf(6211, { Revenues: [17.9, 12.8], [CONTRACT]: [17.9, 20.4] }), [['2023', 17.9, 'Revenues'], ['2024', 20.4, CONTRACT]])
  assert.deepEqual(revenueOf(6798, { Revenues: [8, 8.8], [CONTRACT]: [0.5, 0.6] }), [['2023', 8, 'Revenues'], ['2024', 8.8, 'Revenues']])
  // Also when the part was filed later than the total, and the year before comes from the contract tag too.
  const late = ok(normalize({ ...fx({ ...base, Revenues: [yr('2024-12-31', 8.8, '2025-04-01')], [CONTRACT]: [yr('2023-12-31', 0.5, '2025-03-01'), yr('2024-12-31', 20.4, '2025-03-01')] }), sic: 6282 }, at('2025-06-01')))
  const v = late.annual.revenue?.at(-1)
  assert.deepEqual([v?.value, v?.tag, v?.prior], [20.4, CONTRACT, 0.5])
})

test('lenders and insurers are SIC 6000-6199 and 6300-6499', () => {
  const contractCounts = (sic: number) => revenueOf(sic, { [CONTRACT]: [1.5, 1.7] }) !== undefined
  assert.deepEqual([5999, 6000, 6199, 6200, 6299, 6300, 6499, 6500, 6799, 6800].map(contractCounts), [true, false, false, true, true, false, false, true, true, true])
})

test('the same facts of an industrial firm are read as before', () => {
  assert.deepEqual(revenueOf(3571, { [CONTRACT]: [1.5, 1.7] }), [['2023', 1.5, CONTRACT], ['2024', 1.7, CONTRACT]])
  assert.deepEqual(revenueOf(3571, { Revenues: [17.9, 12.8], [CONTRACT]: [17.9, 20.4] }), [['2023', 17.9, 'Revenues'], ['2024', 12.8, 'Revenues']])
  assert.equal(revenueOf(3571, { [NET]: [53.5, 58.3] }), undefined)
})

test('a declared dividend below half of the paid one in the same report is a side item', () => {
  const dps = (declared: [number, number], paid: [number, number]) => {
    const two = ([a, b]: [number, number]) => ({ u: 'USD/shares', a: [yr('2023-12-31', a, '2025-03-01'), yr('2024-12-31', b, '2025-03-01')] })
    const v = ok(normalize(withDps({ CommonStockDividendsPerShareDeclared: two(declared), CommonStockDividendsPerShareCashPaid: two(paid) }), at('2025-06-01'))).annual.dividendPerShare?.at(-1)
    return [v?.value, v?.prior, v?.tag]
  }
  const [D, P] = ['CommonStockDividendsPerShareDeclared', 'CommonStockDividendsPerShareCashPaid']
  // Prologis: 0.03 and 0.01 declared against 4.04 and 3.84 paid; also a reported zero.
  assert.deepEqual(dps([0.01, 0.03], [3.84, 4.04]), [4.04, 3.84, P])
  assert.deepEqual(dps([0, 0], [3.48, 3.84]), [3.84, 3.48, P])
  // Half or more keeps it: a raised dividend, a larger one, both zero.
  assert.deepEqual(dps([1, 1], [2, 2]), [1, 1, D])
  assert.deepEqual(dps([2, 3], [1.9, 1]), [3, 2, D])
  assert.deepEqual(dps([0, 0], [0, 0]), [0, 0, D])
})

// Three reports, each naming three years; report B restates in a 10x share scale (a split).
const shares = (end: string, val: number, filed: string) => ({ start: `${+end.slice(0, 4) - 1}-${end.slice(5)}`, end, val, accn: `a-${filed}`, form: '10-K', filed })
const dilutedFirm = (): SecCompany => fx({
  Assets: ['2022', '2023', '2024', '2025', '2026'].map((y, i) => bs(`${y}-12-31`, 100 + i, '2022-01-01')),
  WeightedAverageNumberOfDilutedSharesOutstanding: [
    shares('2022-12-31', 2.535e9, '2024-02-01'), shares('2023-12-31', 2.507e9, '2024-02-01'), shares('2024-12-31', 2.494e9, '2024-02-01'),
    shares('2023-12-31', 25.07e9, '2025-02-01'), shares('2024-12-31', 24.94e9, '2025-02-01'), shares('2025-12-31', 24.80e9, '2025-02-01'),
    shares('2024-12-31', 24.94e9, '2026-02-01'), shares('2025-12-31', 24.80e9, '2026-02-01'), shares('2026-12-31', 24.51e9, '2026-02-01')
  ]
})

test('yoy of the diluted shares comes from one report', () => {
  const f = ok(normalize(dilutedFirm(), at('2028-01-01')))
  const y = (e: string) => f.annual.dilutedShares?.find((x) => x.end === e)?.yoy
  assert.ok(Math.abs(y('2023-12-31')! - 0.989) < 0.001)
  assert.ok(Math.abs(y('2026-12-31')! - 0.988) < 0.001)
  assert.ok(y('2023-12-31')! < 1.5)
  assert.equal(y('2022-12-31'), undefined)
  assert.ok(!f.annual.assets?.some((x) => 'yoy' in x))
})

// American Tower's 10-K of 2017 tags one year in thousands; AIG's count really grew 13-fold in 2011.
test('yoy skips a report whose two years differ in scale', () => {
  const tower = (last: number): number | undefined => ok(normalize(fx({
    Assets: ['2024', '2025'].map((y) => bs(`${y}-12-31`, 100, '2022-01-01')),
    WeightedAverageNumberOfDilutedSharesOutstanding: [
      shares('2024-12-31', 400e6, '2026-02-01'), shares('2025-12-31', 423e6, '2026-02-01'), shares('2024-12-31', 400e6, '2027-02-01'), shares('2025-12-31', last, '2027-02-01')
    ]
  }), at('2028-01-01'))).annual.dilutedShares?.find((x) => x.end === '2025-12-31')?.yoy
  assert.equal(tower(423e3), 423 / 400)
  assert.equal(tower(400e9), 423 / 400)
  assert.equal(tower(400e6 * 13), 13)
})

test('yoy respects the cut-off', () => {
  const f = ok(normalize(dilutedFirm(), at('2026-01-15')))
  const d = f.annual.dilutedShares ?? []
  assert.ok(Math.abs(d.find((x) => x.end === '2025-12-31')!.yoy! - 24.80 / 24.94) < 1e-9)
  assert.equal(d.find((x) => x.end === '2026-12-31'), undefined)
})

test('AAPL: FY2010 is still there at 2011-03-01 with prior from the same report', () => {
  const f = ok(normalize(load('aapl'), at('2011-03-01')))
  assert.ok(f.yearEnds.at(-1)?.startsWith('2010-09'))
  const d = f.annual.dilutedShares?.at(-1)
  assert.equal(d?.value, 924712000)
  assert.equal(d?.prior, 907005000)
})

test('liabilities fall back to total minus plain equity, marked', () => {
  const f = ok(normalize(fx({ ...base, LiabilitiesAndStockholdersEquity: [bs('2024-12-31', 120, '2025-03-01')], StockholdersEquity: [bs('2024-12-31', 50, '2025-03-01')] }), at('2025-06-01')))
  const l = f.latest.liabilities
  assert.equal(l?.value, 70)
  assert.equal(l?.mark, 'composed')
  assert.equal(l?.meaning, 'Bilanzsumme minus Eigenkapital, Anteile Dritter als Schulden')
})

test('share count: an old cover value is not used, a diluted value of an older year neither', () => {
  const dil = (end: string, filed: string) => yr(end, 10, filed)
  const old = [{ end: '2024-02-15', val: 99, accn: 'c', form: '10-K', filed: '2024-03-01' }]
  const fresh = [{ end: '2025-02-15', val: 77, accn: 'c2', form: '10-K', filed: '2025-03-01' }]
  const run = (extra: Record<string, unknown[]>) => ok(normalize(fx({ ...base, ...extra }), at('2025-06-01')))
  // cover from an older year, diluted for the newest year: substitute
  const a = run({ EntityCommonStockSharesOutstanding: old, WeightedAverageNumberOfDilutedSharesOutstanding: [dil('2024-12-31', '2025-03-01')] })
  assert.equal(a.latest.shares?.mark, 'substitute')
  assert.equal(a.latest.shares?.value, 10)
  // cover from an older year, diluted only one year behind: no count at all
  const b = run({ EntityCommonStockSharesOutstanding: old, WeightedAverageNumberOfDilutedSharesOutstanding: [dil('2023-12-31', '2024-03-01')] })
  assert.equal(b.latest.shares, undefined)
  assert.deepEqual(b.notReported.shares, ['2024-12-31'])
  // cover filed with the last annual report: used
  const c = run({ EntityCommonStockSharesOutstanding: fresh })
  assert.equal(c.latest.shares?.value, 77)
  assert.equal(c.latest.shares?.mark, 'exact')
})

test('share count: a fresh cover count more than 5x off both the same-year average and the previous count is a filing slip', () => {
  const prevCover = (val: number) => ({ end: '2024-02-15', val, accn: 'c1', form: '20-F', filed: '2024-03-01' })
  const run = (cover: number, diluted: number, prev?: number) => ok(normalize(fx({
    ...base,
    EntityCommonStockSharesOutstanding: [...(prev ? [prevCover(prev)] : []), { end: '2025-02-15', val: cover, accn: 'c2', form: '20-F', filed: '2025-03-01' }],
    WeightedAverageNumberOfDilutedSharesOutstanding: [yr('2024-12-31', diluted, '2025-03-01')]
  }), at('2025-06-01')))
  const shares = (f: ReturnType<typeof run>) => [f.latest.shares?.value, f.latest.shares?.mark, f.latest.shares?.meaning]
  const SUB = 'gewichteter Durchschnitt statt Stand am Stichtag'
  // Alibaba dropped a digit: off from the average and from last year's count
  assert.deepEqual(shares(run(1858037427, 19235000000, 18470000000)), [19235000000, 'substitute', SUB])
  // no previous count: the average alone decides
  assert.deepEqual(shares(run(1858037427, 19235000000)), [19235000000, 'substitute', SUB])
  // MCD tags its average in millions; the count agrees with the previous one and stays
  assert.deepEqual(shares(run(705784744, 716.4, 710398642)), [705784744, 'exact', undefined])
  // HON halved its count during the year: about 0.5 against both, stays
  assert.deepEqual(shares(run(317358518, 642800000, 633653119)), [317358518, 'exact', undefined])
  // band edges 0.2 and 5 stay
  for (const cover of [3847000000, 96175000000]) assert.deepEqual(shares(run(cover, 19235000000)), [cover, 'exact', undefined], String(cover))
  // with a previous count and an average in millions: exactly 0.2 and 5 of the previous count stay, beyond is a slip
  for (const cover of [100000000, 2500000000]) assert.deepEqual(shares(run(cover, 716.4, 500000000)), [cover, 'exact', undefined], String(cover))
  assert.deepEqual(shares(run(99000000, 716.4, 500000000)), [716.4, 'substitute', SUB])
  // a real jump: far from the previous count but near the average, stays
  assert.deepEqual(shares(run(2600000000, 2400000000, 500000000)), [2600000000, 'exact', undefined])
})

test('share count (IFRS): a cover count that includes the firm\'s own shares is not used as the shares in circulation', () => {
  setLang('de')
  const day = (val: number, filed = '2026-02-26') => [bs('2025-12-31', val, filed, '20-F')]
  // Only the tags the SEC download keeps (company.ts drops the rest; the probe showed the gap).
  const kept = (tags: Record<string, Record<string, unknown[]>>) => Object.fromEntries(Object.entries(tags).filter(([k]) => conceptTags('ifrs-full').has(k)))
  const run = (cover: number, ifrs: Record<string, Record<string, unknown[]>>) => ok(normalize(tx({
    dei: { EntityCommonStockSharesOutstanding: { shares: day(cover) } },
    'ifrs-full': kept({ Assets: { EUR: day(100) }, AdjustedWeightedAverageShares: { shares: [{ ...yr('2025-12-31', 1175000000, '2026-02-26'), form: '20-F' }] }, ...ifrs })
  }), at('2026-06-01')))
  const shares = (f: Fundamentals) => [f.latest.shares?.value, f.latest.shares?.mark, f.latest.shares?.meaning]
  // Real figures of the 20-Fs for 2025. SAP: the cover is the issued count (rounded to millions there) and SAP holds own shares.
  assert.deepEqual(shares(run(1228504232, { NumberOfSharesIssued: { shares: day(1229000000) }, TreasuryShares: { EUR: day(6948000000) } })),
    [1175000000, 'substitute', 'gewichteter Durchschnitt, das Deckblatt zählt eigene Aktien mit'])
  // Nokia: the same report names fewer shares in circulation than the cover; that count on the same day is exact
  const nok = run(5742239696, { NumberOfSharesOutstanding: { shares: day(5582534000) }, TreasuryShares: { EUR: day(352000000) } })
  assert.deepEqual([...shares(nok), nok.latest.shares?.tag, nok.latest.shares?.end], [5582534000, 'exact', undefined, 'NumberOfSharesOutstanding', '2025-12-31'])
  // ING: shares in circulation above the cover; Novartis: the same count – the cover stays
  assert.deepEqual(shares(run(2902437688, { NumberOfSharesIssued: { shares: day(3021543000) }, NumberOfSharesOutstanding: { shares: day(3021543000) }, TreasuryShares: { EUR: day(2404000000) } })), [2902437688, 'exact', undefined])
  assert.deepEqual(shares(run(1908151679, { NumberOfSharesOutstanding: { shares: day(1908152000) }, TreasuryShares: { USD: day(50000000) } })), [1908151679, 'exact', undefined])
  // the issued count without own shares held, or from another report, proves nothing
  assert.deepEqual(shares(run(1228504232, { NumberOfSharesIssued: { shares: day(1229000000) } })), [1228504232, 'exact', undefined])
  assert.deepEqual(shares(run(1228504232, { NumberOfSharesIssued: { shares: day(1229000000, '2026-04-01') }, TreasuryShares: { EUR: day(6948000000) } })), [1228504232, 'exact', undefined])
  // Review: a cover equal to the issued count is right when the same report has as many shares in circulation (few own shares)
  assert.deepEqual(shares(run(1000000000, { NumberOfSharesIssued: { shares: day(1000400000) }, NumberOfSharesOutstanding: { shares: day(1000000000) }, TreasuryShares: { EUR: day(10000000) } })), [1000000000, 'exact', undefined])
  // Review: a count in circulation tagged in thousands is no count; the cover stays
  assert.deepEqual(shares(run(5742239696, { NumberOfSharesOutstanding: { shares: day(5582534) } })), [5742239696, 'exact', undefined])
  // Review: own shares tagged as a negative amount count too
  assert.deepEqual(shares(run(1228504232, { NumberOfSharesIssued: { shares: day(1229000000) }, TreasuryShares: { EUR: day(-6948000000) } }))[0], 1175000000)
  // own shares of zero: the issued count is the count in circulation, the cover stays
  assert.deepEqual(shares(run(1228504232, { NumberOfSharesIssued: { shares: day(1229000000) }, TreasuryShares: { EUR: day(0) } })), [1228504232, 'exact', undefined])
  // a count in circulation down to 0.8 of the cover is taken, below it is no count of the same shares
  assert.equal(shares(run(1000000000, { NumberOfSharesOutstanding: { shares: day(800000000) } }))[0], 800000000)
  assert.deepEqual(shares(run(1000000000, { NumberOfSharesOutstanding: { shares: day(790000000) } })), [1000000000, 'exact', undefined])
})

test('share count (IFRS): the own-shares reason only where it decided, and without an average the cover stays', () => {
  setLang('de')
  const day = (val: number, filed = '2026-02-26') => [bs('2025-12-31', val, filed, '20-F')]
  const own = { NumberOfSharesIssued: { shares: day(1228000000) }, TreasuryShares: { EUR: day(6948000000) } }
  const run = (cover: Record<string, unknown>, avg: boolean, assets = day(100)) => ok(normalize(tx({
    dei: { EntityCommonStockSharesOutstanding: { shares: [cover] } },
    'ifrs-full': { Assets: { EUR: assets }, ...(avg ? { AdjustedWeightedAverageShares: { shares: [{ ...yr('2025-12-31', 1175000000, '2026-02-26'), form: '20-F' }] } } : {}), ...own }
  }), at('2026-06-01'))).latest.shares
  // the cover of the same report as the own shares, but an amended annual report came later: the cover is dropped for its age,
  // with the old reason, not the own shares
  const old = run(bs('2025-12-31', 1228000000, '2026-02-26', '20-F'), true, [...day(100), ...day(100, '2026-04-01')])
  assert.deepEqual([old?.value, old?.meaning], [1175000000, 'gewichteter Durchschnitt statt Stand am Stichtag'])
  // no average to take instead: the cover as before, never a gap
  assert.equal(run(bs('2025-12-31', 1228504232, '2026-02-26', '20-F'), false)?.value, 1228504232)
  // review: an average in millions is no count to take instead (a previous cover keeps the slip check from deciding)
  const millions = ok(normalize(tx({
    dei: { EntityCommonStockSharesOutstanding: { shares: [bs('2024-12-31', 1228504232, '2025-02-26', '20-F'), bs('2025-12-31', 1228504232, '2026-02-26', '20-F')] } },
    'ifrs-full': { Assets: { EUR: day(100) }, AdjustedWeightedAverageShares: { shares: [{ ...yr('2025-12-31', 1175, '2026-02-26'), form: '20-F' }] }, ...own }
  }), at('2026-06-01'))).latest.shares
  assert.deepEqual([millions?.value, millions?.mark], [1228504232, 'exact'])
})

// One line per tag the bench (plan 2-1, task 4) added or re-marked; values from the real filings (XEL, LLY, EOG, ED, VZ, D, XOM).
test('bench tags: each is picked up with the right mark', () => {
  const rows: [string, 'revenue' | 'capex' | 'costOfRevenue' | 'dividendsPaid' | 'receivables', number, 'exact' | 'substitute'][] = [
    ['RegulatedAndUnregulatedOperatingRevenue', 'revenue', 14669000000, 'exact'],
    ['PaymentsToAcquireOtherPropertyPlantAndEquipment', 'capex', 7841000000, 'substitute'],
    ['PaymentsToAcquireOilAndGasPropertyAndEquipment', 'capex', 6115000000, 'substitute'],
    ['PaymentsToAcquireOtherProductiveAssets', 'capex', 17011000000, 'substitute'],
    ['PaymentsForConstructionInProcess', 'capex', 4764000000, 'substitute'],
    ['PaymentsForProceedsFromProductiveAssets', 'capex', 12653000000, 'substitute'],
    ['CostOfGoodsSold', 'costOfRevenue', 1000, 'substitute'],
    ['PaymentsOfDividendsCommonStock', 'dividendsPaid', 3995000000, 'substitute'],
    ['ReceivablesNetCurrent', 'receivables', 500, 'substitute']
  ]
  for (const [tag, concept, val, mark] of rows) {
    const stock = concept === 'receivables'
    const f = ok(normalize(fx({ ...base, [tag]: [stock ? bs('2024-12-31', val, '2025-03-01') : yr('2024-12-31', val, '2025-03-01')] }), at('2025-06-01')))
    const v = stock ? f.latest[concept] : f.annual[concept]?.at(-1)
    assert.equal(v?.tag, tag)
    assert.equal(v?.value, val)
    assert.equal(v?.mark, mark)
    assert.equal(!!v?.meaning, mark === 'substitute', tag)
    // The tag holds only other productive assets, never plant and equipment.
    if (tag === 'PaymentsToAcquireOtherProductiveAssets') assert.equal(v?.meaning, 'nur sonstige Anlagen')
  }
})

test('operating income falls back to pretax income plus interest expense, composed; a reported value wins', () => {
  const pre = 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest'
  const run = (extra: Record<string, unknown[]>) => ok(normalize(fx({ ...base, ...extra }), at('2025-06-01')))
  const a = run({ [pre]: [yr('2024-12-31', 90, '2025-03-01')], InterestExpenseNonoperating: [yr('2024-12-31', 10, '2025-03-01')] })
  const o = a.annual.operatingIncome?.at(-1)
  assert.equal(o?.value, 100)
  assert.equal(o?.mark, 'composed')
  assert.equal(o?.meaning, 'Gewinn vor Steuern plus Zinsaufwand')
  const b = run({ [pre]: [yr('2024-12-31', 90, '2025-03-01')], InterestExpense: [yr('2024-12-31', 10, '2025-03-01')], OperatingIncomeLoss: [yr('2024-12-31', 95, '2025-03-01')] })
  assert.equal(b.annual.operatingIncome?.at(-1)?.value, 95)
  assert.equal(b.annual.operatingIncome?.at(-1)?.mark, 'exact')
  assert.equal(run({ [pre]: [yr('2024-12-31', 90, '2025-03-01')] }).annual.operatingIncome, undefined)
})

test('composed operating income needs both parts from the same report and known at the cut-off', () => {
  const pre = 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest'
  const run = (extra: Record<string, unknown[]>, day = '2025-06-01') => ok(normalize(fx({ ...base, ...extra }), at(day)))
  const part = (val: number, filed: string, accn: string) => ({ ...yr('2024-12-31', val, filed), accn })
  // same period, but the parts come from two different filings
  assert.equal(run({ [pre]: [part(90, '2025-03-01', 'k1')], InterestExpense: [part(10, '2025-03-02', 'k2')] }).annual.operatingIncome, undefined)
  // same filing: composed
  assert.equal(run({ [pre]: [part(90, '2025-03-01', 'k1')], InterestExpense: [part(10, '2025-03-01', 'k1')] }).annual.operatingIncome?.at(-1)?.value, 100)
  // interest filed after the cut-off: no value
  assert.equal(run({ [pre]: [part(90, '2025-03-01', 'k1')], InterestExpense: [part(10, '2025-07-01', 'k1')] }).annual.operatingIncome, undefined)
})

test('round B tags: depreciation, total receivables, EBIT with debt-interest substitutes', () => {
  const pre = 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest'
  const run = (extra: Record<string, unknown[]>) => ok(normalize(fx({ ...base, ...extra }), at('2025-06-01')))
  const d = run({ Depreciation: [yr('2024-12-31', 7, '2025-03-01')], DepreciationAndAmortization: [yr('2024-12-31', 9, '2025-03-01')] }).annual.depreciation?.at(-1)
  assert.deepEqual([d?.value, d?.mark], [7, 'exact'])
  const da = run({ DepreciationAndAmortization: [yr('2024-12-31', 9, '2025-03-01')] }).annual.depreciation?.at(-1)
  assert.deepEqual([da?.value, da?.mark, da?.meaning], [9, 'substitute', 'Abschreibung inkl. Amortisation'])
  const r = run({ AccountsReceivableNet: [bs('2024-12-31', 5, '2025-03-01')] }).latest.receivables
  assert.deepEqual([r?.value, r?.mark], [5, 'substitute'])
  for (const [tag, text] of [['InterestExpenseDebt', 'Gewinn vor Steuern plus Zinsen auf Schulden'], ['InterestAndDebtExpense', 'Gewinn vor Steuern plus Schuldenzinsen und -kosten']]) {
    const o = run({ [pre]: [yr('2024-12-31', 90, '2025-03-01')], [tag]: [yr('2024-12-31', 10, '2025-03-01')] }).annual.operatingIncome?.at(-1)
    assert.deepEqual([o?.value, o?.mark, o?.meaning], [100, 'composed', text], tag)
  }
})

test('debt-free: balance sheet, no debt tag with a value, no interest -> zero debt, composed; otherwise nothing', () => {
  const run = (extra: Record<string, unknown[]>) => ok(normalize(fx({ ...base, ...extra }), at('2025-06-01')))
  const f = run({})
  for (const c of ['longTermDebt', 'shortTermDebt'] as const) {
    assert.deepEqual([f.latest[c]?.value, f.latest[c]?.mark, f.latest[c]?.meaning], [0, 'composed', 'keine Finanzschulden ausgewiesen'], c)
    assert.equal(f.balances[c]?.length, 2)
  }
  assert.equal(run({ NotesPayable: [bs('2024-12-31', 5, '2025-03-01')] }).latest.longTermDebt, undefined)
  assert.equal(run({ InterestPaidNet: [yr('2024-12-31', 1, '2025-03-01')] }).latest.shortTermDebt, undefined)
  assert.equal(run({ NotesPayable: [bs('2024-12-31', 0, '2025-03-01')] }).latest.longTermDebt?.value, 0)
  assert.equal(run({ LongTermDebtNoncurrent: [bs('2024-12-31', 5, '2025-03-01')] }).latest.shortTermDebt, undefined)
  assert.ok(['NotesPayable', 'FinanceLeaseLiabilityNoncurrent', 'InterestPaidNet', 'LongTermDebt'].every((x) => CONCEPT_TAGS.has(x)))
})

test('LongTermDebt: decided per year end against a total-debt tag (ADBE-like excludes, TMO-like includes, no total: undecided)', () => {
  const run = (extra: Record<string, unknown[]>) => ok(normalize(fx({ ...base, ...extra }), at('2025-06-01'))).latest.longTermDebt
  const d = (tag: string, v: number) => ({ [tag]: [bs('2024-12-31', v, '2025-03-01')] })
  // ADBE: 4129 non-current + 1499 current = 5628 ~ total 5650
  const adbe = run({ ...d('LongTermDebt', 4129), ...d('DebtCurrent', 1499), ...d('DebtInstrumentCarryingAmount', 5650) })
  assert.deepEqual([adbe?.value, adbe?.includesCurrent, adbe?.meaning], [4129, false, 'ohne kurzfristigen Teil'])
  // TMO: 31072 already holds the current 260, total about 31100
  const tmo = run({ ...d('LongTermDebt', 31072), ...d('LongTermDebtCurrent', 260), ...d('DebtAndCapitalLeaseObligations', 31100) })
  assert.deepEqual([tmo?.value, tmo?.includesCurrent, tmo?.meaning], [31072, true, 'inkl. kurzfristiger Teil'])
  const none = run({ ...d('LongTermDebt', 31072), ...d('LongTermDebtCurrent', 260) })
  assert.equal(none?.includesCurrent, undefined)
})

test('short-term debt in two items (Apple, Walmart): borrowings and the current part of long-term debt add up', () => {
  const run = (...items: [string, number][]) => ok(normalize(fx({ ...base, ...Object.fromEntries(items.map(([tag, v]) => [tag, [bs('2024-12-31', v, '2025-03-01')]])) }), at('2025-06-01'))).latest
  const std = (...items: [string, number][]) => run(...items).shortTermDebt
  const both = std(['CommercialPaper', 8], ['LongTermDebtCurrent', 12])
  assert.deepEqual([both?.value, both?.mark, both?.currentPart], [20, 'composed', 12])
  // Short-term borrowings hold the commercial paper already; the total alone is taken as it is.
  assert.equal(std(['ShortTermBorrowings', 9], ['CommercialPaper', 8], ['LongTermDebtCurrent', 12])?.value, 21)
  assert.equal(std(['DebtCurrent', 25], ['ShortTermBorrowings', 9], ['LongTermDebtCurrent', 12])?.value, 25)
  assert.equal(std(['LongTermDebtCurrent', 12])?.value, 12)
  // T-Mobile states one item under both tags; Exelon's current part of 2019 is a slip below zero.
  assert.equal(std(['ShortTermBorrowings', 12], ['LongTermDebtCurrent', 12])?.value, 12)
  assert.equal(std(['ShortTermBorrowings', 12], ['CommercialPaper', 5], ['LongTermDebtCurrent', 12])?.value, 12)
  assert.equal(std(['ShortTermBorrowings', 9], ['LongTermDebtCurrent', -40])?.value, 9)
  // General Mills: a later 10-Q repeats the borrowings alone; the annual report still has both. Restated there, nothing is mixed.
  const later = (v: number) => ok(normalize(fx({ ...base, ShortTermBorrowings: [bs('2024-12-31', 9, '2025-03-01'), bs('2024-12-31', v, '2025-05-01', '10-Q')], LongTermDebtCurrent: [bs('2024-12-31', 12, '2025-03-01')] }), at('2025-06-01'))).latest.shortTermDebt?.value
  assert.deepEqual([later(9), later(7)], [21, 7])
  // Whether LongTermDebt holds the current part is still found out from the part, not from the sum.
  assert.equal(run(['CommercialPaper', 8], ['LongTermDebt', 90], ['LongTermDebtCurrent', 12], ['DebtInstrumentCarryingAmount', 91]).longTermDebt?.includesCurrent, true)
  assert.equal(run(['CommercialPaper', 8], ['LongTermDebt', 78], ['LongTermDebtCurrent', 12], ['DebtInstrumentCarryingAmount', 91]).longTermDebt?.includesCurrent, false)
})

test('lastAnnual is the newest annual report, even when a 10-Q came later', () => {
  const row = (end: string, form: string, filed: string, accn: string) => ({ end, val: 100, accn, form, filed })
  const c: SecCompany = {
    cik: '1', name: 'X', sic: 3571,
    facts: { 'us-gaap': { Assets: { units: { USD: [row('2022-12-31', '10-K', '2023-02-10', 'a1'), row('2023-12-31', '10-K', '2024-02-10', 'a2'), row('2024-09-30', '10-Q', '2024-11-05', 'a3')] } } } }
  }
  const f = ok(normalize(c, at('2025-01-15')))
  assert.equal(f.lastReport?.form, '10-Q')
  assert.deepEqual(f.lastAnnual, { end: '2023-12-31', filed: '2024-02-10', form: '10-K' })
})

test('IFRS: BondsIssued is not a long-term debt figure, but it still keeps the firm from looking debt-free', () => {
  const rows = (end: string) => [bs(end, 100, '2025-03-01', '20-F')]
  const run = (extra: Record<string, Record<string, unknown[]>>) => ok(normalize(tx({ 'ifrs-full': { Assets: { USD: rows('2024-12-31') }, ...extra } }), at('2025-06-01')))
  const bonds = run({ BondsIssued: { USD: rows('2024-12-31') } })
  assert.equal(bonds.balances.longTermDebt, undefined)
  assert.notEqual(bonds.latest.longTermDebt?.tag, 'NoDebtTag')
  // the non-current figure is used as before
  const nc = run({ LongtermBorrowings: { USD: rows('2024-12-31') }, BondsIssued: { USD: rows('2024-12-31') } })
  assert.equal(nc.latest.longTermDebt?.tag, 'LongtermBorrowings')
})

test('IFRS capex: the PPE tag beats every substitute in the same year, the intangibles-only substitute is kept, other-long-term-assets is never used', () => {
  setLang('de')
  const f = (extra: Record<string, number>, filed = '2025-03-01') => ok(normalize(tx({ 'ifrs-full': {
    Assets: { USD: [bs('2024-12-31', 100, filed, '20-F')] },
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, { USD: [{ ...yr('2024-12-31', v, filed), form: '20-F' }] }]))
  } }), at('2025-06-01'))).annual.capex?.at(-1)
  const ppe = 'PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities'
  const intang = 'PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities'
  assert.deepEqual([f({ [ppe]: 7, [intang]: 3 })?.value, f({ [ppe]: 7, [intang]: 3 })?.mark], [7, 'exact'])
  assert.deepEqual([f({ [intang]: 3 })?.value, f({ [intang]: 3 })?.meaning], [3, 'nur immaterielle Werte'])
  assert.equal(f({ PurchaseOfOtherLongtermAssetsClassifiedAsInvestingActivities: 9 }), undefined)
  setLang('en')
})

test('epsDiluted is read per year in currency per share', () => {
  const c = withDps({ EarningsPerShareDiluted: { u: 'pure', a: [yr('2024-12-31', 9, '2025-03-01')] } })
  const g = (c.facts as any)['us-gaap']
  g.EarningsPerShareDiluted.units.USD = [yr('2024-12-31', 8, '2025-03-01')]
  g.EarningsPerShareDiluted.units['USD/shares'] = [yr('2024-12-31', 6.1, '2025-03-01'), yr('2023-12-31', 5.9, '2025-03-01')]
  const v = ok(normalize(c, at('2025-06-01'))).annual.epsDiluted?.find((x) => x.end === '2024-12-31')
  assert.equal(v?.value, 6.1)
  assert.equal(v?.prior, 5.9)
})

test('readFacts keeps quarterly and ten-q year facts, drops unknown and broken ones', () => {
  const q = { start: '2024-10-01', end: '2024-12-31', val: 1.5, accn: 'q', form: '10-Q', filed: '2025-02-01' }
  const long = { start: '2024-01-01', end: '2024-12-31', val: 5, accn: 'l', form: '10-Q', filed: '2025-02-01' }
  const c = fx({ Assets: base.Assets })
  ;(c.facts as any)['us-gaap'].EarningsPerShareDiluted = { units: { 'USD/shares': [
    q, long, { ...q, accn: 'today', filed: '2025-06-01' }, { ...q, accn: 'bad', val: '1' }, { ...q, accn: 'nodate', end: 'x' }
  ] } }
  const got = readFacts(c, 'us-gaap', 'EarningsPerShareDiluted', at('2025-06-01'))
  assert.deepEqual(got.map((f) => f.accn), ['q', 'l'])
  assert.equal(got[0].unit, 'USD/shares')
  assert.deepEqual(readFacts(c, 'us-gaap', 'Missing', at('2025-06-01')), [])
})

test('short-term debt: the part that is the current part of long-term debt is known for every tag', () => {
  const std = (...items: [string, number][]) => ok(normalize(fx({ ...base, ...Object.fromEntries(items.map(([tag, v]) => [tag, [bs('2024-12-31', v, '2025-03-01')]])) }), at('2025-06-01'))).latest.shortTermDebt
  assert.equal(std(['LongTermDebtCurrent', 50])?.currentPart, 50)
  assert.deepEqual([std(['DebtCurrent', 80], ['LongTermDebtCurrent', 50])?.value, std(['DebtCurrent', 80], ['LongTermDebtCurrent', 50])?.currentPart], [80, 50])
  // One item under both tags (T-Mobile): all of it.
  assert.equal(std(['ShortTermBorrowings', 12], ['LongTermDebtCurrent', 12])?.currentPart, 12)
  // A later 10-Q repeats the total alone: the annual report still names the part.
  const again = ok(normalize(fx({ ...base, DebtCurrent: [bs('2024-12-31', 80, '2025-03-01'), bs('2024-12-31', 80, '2025-05-01', '10-Q')], LongTermDebtCurrent: [bs('2024-12-31', 50, '2025-03-01')] }), at('2025-06-01'))).latest.shortTermDebt
  assert.deepEqual([again?.value, again?.currentPart], [80, 50])
  // Not stated, or a slip: unknown.
  assert.equal(std(['DebtCurrent', 80])?.currentPart, undefined)
  assert.equal(std(['DebtCurrent', 80], ['LongTermDebtCurrent', -40])?.currentPart, undefined)
  assert.equal(std(['DebtCurrent', 80], ['LongTermDebtCurrent', 90])?.currentPart, undefined)
})
