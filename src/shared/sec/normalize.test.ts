import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setLang } from '../i18n.ts'
import { isGap } from '../analysis/asof.ts'
import type { SecCompany } from '../../data/sec/company.ts'
import { atYear, CONCEPT_TAGS, isFinance, knownAt, normalize, type Fundamentals } from './normalize.ts'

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

test('SAP: IFRS firms are a gap for now', () => {
  setLang('de')
  assert.deepEqual(normalize(load('sap'), at('2026-06-01')), { what: 'Firmendaten', reason: 'Auslandsfirma (IFRS) – folgt in Teil 2-2' })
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

test('lastAnnual is the newest annual report, even when a 10-Q came later', () => {
  const row = (end: string, form: string, filed: string, accn: string) => ({ end, val: 100, accn, form, filed })
  const c: SecCompany = {
    cik: '1', name: 'X', sic: 3571,
    facts: { 'us-gaap': { Assets: { units: { USD: [row('2022-12-31', '10-K', '2023-02-10', 'a1'), row('2023-12-31', '10-K', '2024-02-10', 'a2'), row('2024-09-30', '10-Q', '2024-11-05', 'a3')] } } } }
  }
  const f = ok(normalize(c, at('2025-01-15')))
  assert.equal(f.lastReport?.form, '10-Q')
  assert.deepEqual(f.lastAnnual, { end: '2023-12-31', filed: '2024-02-10' })
})
