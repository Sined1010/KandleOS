import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLang, setLang } from '../i18n.ts'
import { STOCKS } from '../sec/concepts.ts'
import { normalize, type Concept, type Fundamentals, type SecValue } from '../sec/normalize.ts'
import { altman, beneish, fillBalance, fillBalanceShort, netDebtOf, piotroski, type Score } from './balance.ts'
import { ALLOWED, checkNumbers } from './numberCheck.ts'
import { limitList, limitNote, newSheet } from './facts.ts'
import type { MarketCap } from './marketCap.ts'

setLang('de')
const Y0 = '2023-12-31'
const Y1 = '2024-12-31'
type Row = [number, number] | [number, number, { mark?: 'substitute' | 'composed'; meaning?: string; prior?: number; tag?: string; tag0?: string; includes?: boolean; part?: number }]
// One entry per concept: [value in the earlier year, value in the later year].
function fund(rows: Partial<Record<Concept, Row>>, sic: number | null = 3571): Fundamentals {
  const f: Fundamentals = {
    cik: '1', name: 'X', sic, currency: 'USD', asOf: 0, lastReport: { form: '10-K', end: Y1, filed: '2025-02-10' }, taxonomy: 'us-gaap', lastAnnual: { end: Y1, filed: '2025-02-10', form: '10-K' },
    yearEnds: [Y0, Y1], annual: {}, balances: {}, latest: {}, notReported: {}
  }
  for (const [c, row] of Object.entries(rows) as [Concept, Row][]) {
    const make = (value: number, end: string, prior?: number): SecValue => ({
      value, end, filed: '2025-02-10', form: '10-K', accn: 'a', tag: (end === Y0 ? row[2]?.tag0 : undefined) ?? row[2]?.tag ?? c, mark: row[2]?.mark ?? 'exact',
      ...(row[2]?.meaning && { meaning: row[2].meaning }), ...(row[2]?.includes !== undefined && { includesCurrent: row[2].includes }), ...(row[2]?.part !== undefined && { currentPart: row[2].part }), ...(prior !== undefined && { prior }),
      ...(STOCKS.has(c) ? {} : { start: end.replace(/-12-31/, '-01-01') })
    })
    const vals = [make(row[0], Y0), make(row[1], Y1, row[2]?.prior)]
    ;(STOCKS.has(c) ? f.balances : f.annual)[c] = vals
  }
  return f
}
const cap = (value: number, extra: Partial<MarketCap> = {}): MarketCap => ({ value, shares: value, factor: 1, date: '2025-03-01', currency: 'USD', ...extra })
const num = (s: Score): number => {
  assert.ok('value' in s, JSON.stringify(s))
  return s.value
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`)

// Both years equal: all eight Beneish indices are 1, accruals 0.
const flat: Partial<Record<Concept, Row>> = {
  revenue: [1000, 1000], receivables: [100, 100], grossProfit: [400, 400], currentAssets: [300, 300], ppe: [200, 200],
  assets: [1000, 1000], depreciation: [50, 50], sga: [100, 100], currentLiabilities: [150, 150], longTermDebt: [250, 250],
  netIncome: [80, 80], cfo: [80, 80]
}

test('Beneish: all indices 1 and no accruals gives -2.48', () => near(num(beneish(fund(flat))), -2.48))

test('Beneish: a gross margin at or below zero turns its index around, so a gap says so instead of a score', () => {
  // Better (-46 % to -24 %, Rivian 2024), worse (-28 % to -57 %, Plug 2023), across zero, exactly zero.
  for (const grossProfit of [[-460, -240], [-280, -570], [100, -50], [-50, 100], [0, 100]] as Row[]) {
    const sc = beneish(fund({ ...flat, grossProfit }))
    assert.ok('missing' in sc, JSON.stringify(sc))
    assert.equal(sc.reason, 'Rohmarge nicht positiv')
  }
  // What else is missing is still named.
  const { sga: _s, ...noSga } = flat
  const sc = beneish(fund({ ...noSga, grossProfit: [-460, -240] }))
  assert.ok('missing' in sc && sc.reason === undefined && sc.missing.includes('sga'))
})

test('Beneish DEPI: depreciation alone is exact; D&A is a substitute only with the same tag in both years', () => {
  near(num(beneish(fund({ ...flat, depreciation: [50, 50, { tag: 'Depreciation' }] }))), -2.48)
  const da = { mark: 'substitute', meaning: 'Abschreibung inkl. Amortisation', tag: 'DepreciationAndAmortization' } as const
  const same = beneish(fund({ ...flat, depreciation: [50, 50, da] }))
  near(num(same), -2.48)
  assert.deepEqual('subs' in same && same.subs, ['depreciation\u0000Abschreibung inkl. Amortisation'])
  const diff = beneish(fund({ ...flat, depreciation: [50, 50, { ...da, tag0: 'DepreciationDepletionAndAmortization' }] }))
  assert.ok('missing' in diff)
  assert.deepEqual(diff.missing, ['depreciation'])
})

test('Beneish LVGI and Piotroski leverage use the non-current debt when LongTermDebt includes the current part', () => {
  const lt = { mark: 'substitute', meaning: 'inkl. kurzfristiger Teil', tag: 'LongTermDebt', includes: true } as const
  // Y: 300 incl. 50 current -> 250; P: 250 incl. 50 -> 200
  const m = beneish(fund({ ...flat, longTermDebt: [250, 300, lt], shortTermDebt: [50, 50, { tag: 'LongTermDebtCurrent', mark: 'substitute', meaning: 'x' }] }))
  near(num(m), -2.48 - 0.327 * ((150 + 250) / (150 + 200) - 1))
  const p = piotroski(fund({
    netIncome: [50, 100], assets: [1000, 1000], cfo: [90, 150], currentAssets: [400, 500], currentLiabilities: [200, 200],
    dilutedShares: [100, 100, { prior: 100 }], grossProfit: [200, 270], revenue: [500, 600],
    longTermDebt: [230, 240, lt], shortTermDebt: [20, 100, { tag: 'LongTermDebtCurrent', mark: 'substitute', meaning: 'x' }]
  }))
  assert.ok('parts' in p)
  assert.equal(p.parts.dLeverage, 1)
})

test('LongTermDebt that is already non-current (ADBE-like) or undecided is not reduced; the subtraction never goes below 0', () => {
  const std = { tag: 'DebtCurrent', mark: 'substitute', meaning: 'x' } as const
  const lt = (includes?: boolean) => ({ mark: 'substitute', meaning: 'inkl. kurzfristiger Teil', tag: 'LongTermDebt', ...(includes !== undefined && { includes }) }) as const
  const m = (l: ReturnType<typeof lt>, sd = 50, y = 300) => beneish(fund({ ...flat, longTermDebt: [250, y, l], shortTermDebt: [sd, sd, std] }))
  // excluded (already non-current): 300 stays 300; undecided: no subtraction either, and it says so
  near(num(m(lt(false))), -2.48 - 0.327 * ((150 + 300) / (150 + 250) - 1))
  const u = m(lt())
  near(num(u), -2.48 - 0.327 * ((150 + 300) / (150 + 250) - 1))
  assert.ok('subs' in u && u.subs?.includes('longTermDebt\u0000ob der kurzfristige Teil enthalten ist, ist unklar'))
  // included but the current debt is larger than the figure: floor at 0
  near(num(beneish(fund({ ...flat, longTermDebt: [250, 30, lt(true)], shortTermDebt: [50, 100, std] }))), -2.48 - 0.327 * (150 / 350 - 1))
})

test('Beneish DEPI: D&A with the same tag in both years stands in when the depreciation tags differ', () => {
  const da = { mark: 'substitute', meaning: 'Abschreibung inkl. Amortisation', tag: 'DepreciationDepletionAndAmortization' } as const
  // P: exact Depreciation, Y: only D&A -> depreciation tags differ; da is DDA in both years
  const f = fund({ ...flat, depreciation: [50, 50, { ...da, tag0: 'Depreciation', mark: 'substitute' }], da: [50, 50, { tag: 'DepreciationDepletionAndAmortization' }] })
  f.annual.depreciation![0] = { ...f.annual.depreciation![0], mark: 'exact', tag: 'Depreciation' }
  const sc = beneish(f)
  near(num(sc), -2.48)
  assert.ok('subs' in sc && sc.subs?.includes('depreciation\u0000Abschreibung inkl. Amortisation'))
})

test('Beneish: an incomplete input is a gap that names the part in plain words', () => {
  const { sga: _s, ...noSga } = ratios
  const s = sheet()
  fillBalance(s, fund(noSga), cap(1000))
  const g = s.gaps.find((x) => x.what === 'Beneish M-Score')
  assert.equal(g?.reason, 'Bestandteil fehlt: Verwaltungs- und Vertriebskosten')
})

test('Beneish: a substitute is fine when the same tag supplies it in both years, a different tag is a gap', () => {
  const sub = { mark: 'substitute', meaning: 'alle Forderungen, nicht nur aus Lieferungen', tag: 'ReceivablesNetCurrent' } as const
  const same = beneish(fund({ ...flat, receivables: [100, 100, sub] }))
  near(num(same), -2.48)
  assert.deepEqual('subs' in same && same.subs, ['receivables\u0000alle Forderungen, nicht nur aus Lieferungen'])
  const diff = beneish(fund({ ...flat, receivables: [100, 100, { ...sub, tag0: 'AccountsNotesAndLoansReceivableNetCurrent' }] }))
  assert.ok('missing' in diff)
  assert.deepEqual(diff.missing, ['receivables'])
})

test('Beneish: the substitute note reaches the M-Score fact', () => {
  const s = sheet()
  const sub = { mark: 'substitute', meaning: 'alle Forderungen, nicht nur aus Lieferungen', tag: 'ReceivablesNetCurrent' } as const
  fillBalance(s, fund({ ...ratios, receivables: [100, 100, sub] }), cap(1000))
  assert.ok(s.facts.some((x) => x.label === 'Beneish M-Score'))
  assert.ok(s.notes.includes('Beneish M-Score: Forderungen ersatzweise: alle Forderungen, nicht nur aus Lieferungen'))
})

test('Beneish: pairs years by year end even when an earlier year has no value', () => {
  const f = fund(flat)
  f.yearEnds = ['2022-12-31', Y0, Y1]
  near(num(beneish(f)), -2.48)
})

const alt: Partial<Record<Concept, Row>> = { currentAssets: [400, 400], currentLiabilities: [300, 300], retainedEarnings: [200, 200], operatingIncome: [100, 100], assets: [1000, 1000], liabilities: [500, 500], revenue: [1000, 1000], equity: [500, 500] }

test('Altman Z (manufacturer): 2.93, variant z', () => {
  const z = altman(fund(alt), cap(1000))
  near(num(z), 2.93)
  assert.equal(z.variant, 'z')
})

test("Altman Z'' (software): 3.03, variant z2, no market value needed", () => {
  const z = altman(fund(alt, 7372), { what: 'Börsenwert', reason: 'x' })
  near(num(z), 3.03)
  assert.equal(z.variant, 'z2')
})

test('Altman Z without a market value is a gap, not a score', () => {
  const z = altman(fund(alt), { what: 'Börsenwert', reason: 'x' })
  assert.ok('missing' in z)
  assert.ok(z.missing.includes('shares'))
})

test('Piotroski: a firm better in all nine points scores 9', () => {
  const f = fund({
    netIncome: [50, 100], assets: [1000, 1000], cfo: [90, 150], longTermDebt: [300, 200], currentAssets: [400, 500], currentLiabilities: [200, 200],
    dilutedShares: [100, 100, { prior: 100 }], grossProfit: [200, 270], revenue: [500, 600]
  })
  assert.equal(num(piotroski(f)), 9)
})

test('Piotroski: a 10:1 split between the years gives the "no new shares" point when prior is restated', () => {
  const f = fund({
    netIncome: [50, 100], assets: [1000, 1000], cfo: [90, 150], longTermDebt: [300, 200], currentAssets: [400, 500], currentLiabilities: [200, 200],
    dilutedShares: [10, 100, { prior: 100 }], grossProfit: [200, 270], revenue: [500, 600]
  })
  const s = piotroski(f)
  assert.ok('parts' in s)
  assert.equal(s.parts.noNewShares, 1)
})

test('Piotroski: without currentAssets there is no score', () => {
  const f = fund({ netIncome: [50, 100], assets: [1000, 1000], cfo: [90, 150] })
  const s = piotroski(f)
  assert.ok('missing' in s)
  assert.ok(s.missing.includes('currentAssets'))
})

const ratios: Partial<Record<Concept, Row>> = {
  ...flat, ...alt, da: [50, 50], cash: [100, 100], interestExpense: [10, 10], capex: [40, 40], dilutedShares: [100, 100, { prior: 100 }]
}
const sheet = () => newSheet('thesis', ['X'], 0, 'de')

test('fillBalance: finance firms get a gap and no score facts', () => {
  const s = sheet()
  fillBalance(s, fund(ratios, 6021), cap(1000))
  assert.ok(s.gaps.some((g) => g.what === 'Bilanz-Check' && g.reason === 'nicht sinnvoll bei Finanzfirmen'))
  assert.equal(s.facts.length, 0)
  assert.equal(s.gaps.length, 1)
})

test('fillBalance: scores, thresholds with ids, ratios, source line', () => {
  const s = sheet()
  fillBalance(s, fund(ratios), cap(1000))
  const by = (l: string) => s.facts.find((x) => x.label === l)
  assert.equal(by('Piotroski F-Score')?.source, 'SEC (10-K vom 2025-02-10)')
  near(by('Altman Z-Score')?.value ?? NaN, 2.93)
  assert.equal(by('Altman Z: Gefahrenzone unter')?.value, 1.81)
  assert.equal(by('Altman Z: sichere Zone ab')?.value, 2.99)
  near(by('Beneish M-Score')?.value ?? NaN, -2.48)
  assert.equal(by('Beneish M-Score: Prüfschwelle')?.value, -1.78)
  near(by('Nettoschulden zu EBITDA')?.value ?? NaN, (250 - 100) / 150)
  near(by('Verbindlichkeiten zu Eigenkapital')?.value ?? NaN, 1)
  near(by('Liquiditätsgrad')?.value ?? NaN, 400 / 300)
  near(by('Zinsdeckung')?.value ?? NaN, 10)
  assert.ok(!by('Reichweite der Kasse in Monaten'), 'FCF is positive')
  assert.ok(s.facts.every((x) => Number.isFinite(x.value)))
})

test('fillBalance: negative free cash flow gives the cash runway in months', () => {
  const s = sheet()
  fillBalance(s, fund({ ...ratios, cfo: [-10, -20], capex: [5, 10], cash: [100, 90] }), cap(1000))
  near(s.facts.find((x) => x.label === 'Reichweite der Kasse in Monaten')?.value ?? NaN, (90 / 30) * 12)
})

const above: Partial<Record<Concept, Row>> = { ...ratios, netIncome: [80, 500], revenue: [1000, 3000] }

test('fillBalance: M-Score above the threshold adds the fixed sentence with the threshold id, in German and English', () => {
  const before = getLang()
  try {
    for (const [lang, sentence] of [
      ['de', (id: number) => `Der M-Score liegt über der Prüfschwelle −1,78 [${id}]. Die Kennzahl ist ein statistischer Hinweis, genauer hinzusehen, kein Befund.`],
      ['en', (id: number) => `The M-Score is above the review threshold of −1.78 [${id}]. The figure is a statistical hint to look closer, not a finding.`]
    ] as const) {
      setLang(lang)
      for (const fill of [fillBalance, fillBalanceShort]) {
        const s = sheet()
        fill(s, fund(above), cap(1000))
        const m = s.facts.find((x) => x.label === 'Beneish M-Score')
        assert.ok(m && m.value > -1.78, String(m?.value))
        const limit = s.facts.find((x) => x.value === -1.78)!
        assert.ok(s.notes.includes(sentence(limit.id)), `${lang} ${s.notes.join('|')}`)
        // A model that copies the sheet's sentence word for word gets no mark.
        const copy = checkNumbers(sentence(limit.id), s.facts, lang, ALLOWED.rating, s.notes)
        assert.deepEqual([copy.untagged, copy.mismatched], [0, 0], copy.text)
      }
    }
  } finally {
    setLang(before)
  }
})

test('fillBalance: a substitute value is named in the sheet; a Beneish substitute becomes a gap', () => {
  const s = sheet()
  const dep = { mark: 'substitute', meaning: 'Abschreibung inkl. Amortisation', tag: 'DepreciationAndAmortization', tag0: 'DepreciationDepletionAndAmortization' } as const
  fillBalance(s, fund({ ...ratios, depreciation: [50, 50, dep], da: [50, 50, { mark: 'substitute', meaning: 'nur Abschreibung', tag: 'Depreciation' }] }), cap(1000))
  assert.ok(s.gaps.some((g) => g.what === 'Beneish M-Score' && g.reason === 'unterschiedliche Angaben in den beiden Jahren: Abschreibung (Abschreibung inkl. Amortisation)'))
  assert.ok(!s.facts.some((x) => x.label === 'Beneish M-Score'))
  assert.ok(s.notes.some((n) => n === 'Nettoschulden zu EBITDA: Abschreibungen ersatzweise: nur Abschreibung'))
})

test('fillBalance: a cap that is a gap lands in the gaps and Altman Z is a gap', () => {
  const s = sheet()
  fillBalance(s, fund(ratios), { what: 'Börsenwert', reason: 'Splits nicht bekannt' })
    assert.ok(s.gaps.some((g) => g.what === 'Altman Z-Score' && g.reason.includes('Aktienzahl')))
})

test('fillBalance: the source date is the annual filing, not a later 10-Q that repeats the balance sheet', () => {
  const f = fund(ratios)
  f.balances.assets = f.balances.assets!.map((v) => (v.end === Y1 ? { ...v, filed: '2025-05-10', form: '10-Q' } : v))
  const s = sheet()
  fillBalance(s, f, cap(1000))
  assert.ok(s.facts.length > 0)
  assert.ok(s.facts.every((x) => x.source === 'SEC (10-K vom 2025-02-10)'))
})

test('fillBalance: LongTermDebt (incl. current part) plus DebtCurrent is not counted twice in net debt', () => {
  const lt = { mark: 'substitute', meaning: 'inkl. kurzfristiger Teil', tag: 'LongTermDebt', includes: true } as const
  const run = (std: string) => {
    const s = sheet()
    fillBalance(s, fund({ ...ratios, longTermDebt: [250, 250, lt], shortTermDebt: [20, 20, { tag: std }] }), cap(1000))
    return s.facts.find((x) => x.label === 'Nettoschulden zu EBITDA')?.value
  }
  near(run('DebtCurrent') ?? NaN, (250 - 100) / 150)
  near(run('LongTermDebtCurrent') ?? NaN, (250 - 100) / 150)
  near(run('ShortTermBorrowings') ?? NaN, (250 + 20 - 100) / 150)
})

test('fillBalance: IFRS Borrowings (the total) plus any IFRS current-borrowing tag is not counted twice in net debt', () => {
  const lt = { mark: 'substitute', meaning: 'inkl. kurzfristiger Teil', tag: 'Borrowings', includes: true } as const
  const run = (std: string) => {
    const s = sheet()
    fillBalance(s, fund({ ...ratios, longTermDebt: [250, 250, lt], shortTermDebt: [20, 20, { tag: std }] }), cap(1000))
    return s.facts.find((x) => x.label === 'Nettoschulden zu EBITDA')?.value
  }
  for (const std of ['CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings', 'ShorttermBorrowings', 'CurrentPortionOfLongtermBorrowings']) near(run(std) ?? NaN, (250 - 100) / 150)
})

test('IFRS firm from the SEC facts: Borrowings and current borrowings count the current part once in net debt, with the note', () => {
  const row = (end: string, val: number, start?: string) => ({ ...(start && { start }), end, val, accn: `a-${end}`, form: '20-F', filed: `${+end.slice(0, 4) + 1}-03-01` })
  const bal = (v0: number, v1: number) => ({ units: { EUR: [row(Y0, v0), row(Y1, v1)] } })
  const flow = (v0: number, v1: number) => ({ units: { EUR: [row(Y0, v0, '2023-01-01'), row(Y1, v1, '2024-01-01')] } })
  const f = normalize({
    cik: '1', name: 'X', sic: 3571,
    facts: {
      'ifrs-full': {
        Assets: bal(1000, 1000), Revenue: flow(1000, 1000), ProfitLossFromOperatingActivities: flow(120, 120), DepreciationAndAmortisationExpense: flow(30, 30),
        CashAndCashEquivalents: bal(100, 100), Borrowings: bal(250, 250), CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings: bal(20, 20)
      }
    }
  }, Date.parse('2025-06-01T12:00:00Z') / 1000) as Fundamentals
  assert.equal(f.latest.longTermDebt?.includesCurrent, true)
  const s = sheet()
  fillBalance(s, f, cap(1000, { currency: 'EUR' }))
  const nd = s.facts.find((x) => x.label === 'Nettoschulden zu EBITDA')
  near(nd?.value ?? NaN, (250 - 100) / 150)
  assert.equal(nd?.source, 'SEC (20-F vom 2025-03-01)')
  assert.ok(s.notes.includes('Nettoschulden zu EBITDA: langfristige Schulden ersatzweise: inkl. kurzfristiger Teil'), s.notes.join('|'))
})

test('IFRS CurrentFinancialAssets that hold the cash (UL-like) are never subtracted as securities; the other current financial assets are, as a substitute', () => {
  const row = (end: string, val: number, start?: string) => ({ ...(start && { start }), end, val, accn: `a-${end}`, form: '20-F', filed: `${+end.slice(0, 4) + 1}-03-01` })
  const bal = (v: number) => ({ units: { EUR: [row(Y0, v), row(Y1, v)] } })
  const flow = (v: number) => ({ units: { EUR: [row(Y0, v, '2023-01-01'), row(Y1, v, '2024-01-01')] } })
  const f = normalize({
    cik: '1', name: 'X', sic: 2840,
    facts: {
      'ifrs-full': {
        Assets: bal(1000), Revenue: flow(1000), ProfitLossFromOperatingActivities: flow(120), DepreciationAndAmortisationExpense: flow(30),
        Borrowings: bal(250), CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings: bal(20),
        // Unilever: the IFRS 7 total of current financial assets = cash + other current financial assets.
        CashAndCashEquivalents: bal(100), OtherCurrentFinancialAssets: bal(30), CurrentFinancialAssets: bal(130)
      }
    }
  }, Date.parse('2025-06-01T12:00:00Z') / 1000) as Fundamentals
  assert.equal(f.latest.securities?.tag, 'OtherCurrentFinancialAssets')
  const s = sheet()
  fillBalance(s, f, cap(1000, { currency: 'EUR' }))
  near(s.facts.find((x) => x.label === 'Nettoschulden zu EBITDA')?.value ?? NaN, (250 - 100 - 30) / 150)
})

test('fillBalance: a composed value is named in the sheet, not blocked', () => {
  const s = sheet()
  const comp = { mark: 'composed', meaning: 'Gewinn vor Steuern plus Zinsaufwand' } as const
  fillBalance(s, fund({ ...ratios, operatingIncome: [100, 100, comp] }), cap(1000))
  assert.ok(s.facts.some((x) => x.label === 'Altman Z-Score'))
  for (const l of ['Altman Z-Score', 'Zinsdeckung', 'Nettoschulden zu EBITDA'])
    assert.ok(s.notes.includes(l + ': zusammengesetzt: Gewinn vor Steuern plus Zinsaufwand'), l)
  const liab = sheet()
  fillBalance(liab, fund({ ...ratios, liabilities: [500, 500, { mark: 'composed', meaning: 'Bilanzsumme minus Eigenkapital' }] }), cap(1000))
  assert.ok(liab.notes.includes('Verbindlichkeiten zu Eigenkapital: zusammengesetzt: Bilanzsumme minus Eigenkapital'))
})

const nine: Partial<Record<Concept, Row>> = {
  netIncome: [50, 100], assets: [1000, 1000], cfo: [90, 150], longTermDebt: [300, 200], currentAssets: [400, 500], currentLiabilities: [200, 200],
  dilutedShares: [100, 100, { prior: 100 }], grossProfit: [200, 270], revenue: [500, 600]
}

test('Piotroski: exactly one untestable point gives a score over 8 points that says so', () => {
  const { grossProfit: _g, ...rest } = nine
  const sc = piotroski(fund(rest))
  assert.ok('parts' in sc)
  assert.equal(sc.value, 8)
  assert.equal(sc.of, 8)
  assert.deepEqual(sc.untestable, [{ point: 'dMargin', missing: ['costOfRevenue'] }])
  const s = sheet()
  const { grossProfit: _gp, ...noGp } = ratios
  fillBalance(s, fund({ ...noGp, ...rest }), cap(1000))
  assert.equal(s.facts.find((x) => x.label === 'Piotroski F-Score')?.value, 8)
  assert.equal(s.facts.find((x) => x.label === 'Piotroski F-Score: prüfbare Punkte')?.value, 8)
  assert.ok(s.notes.includes('Piotroski F-Score: 8 [1] von 8 [2] prüfbaren Punkten, nicht prüfbar: Rohmarge gestiegen (nicht gemeldet: Umsatzkosten)'), s.notes.join('|'))
})

test('Piotroski: two untestable points are a gap again', () => {
  const { grossProfit: _g, currentAssets: _c, ...rest } = nine
  const sc = piotroski(fund(rest))
  assert.ok('missing' in sc)
  assert.deepEqual([...sc.missing].sort(), ['costOfRevenue', 'currentAssets'])
})

test('a debt-free year (composed zero debt) is used and named in every fact that uses it', () => {
  const free = { mark: 'composed', meaning: 'keine Finanzschulden ausgewiesen', tag: 'none' } as const
  const s = sheet()
  fillBalance(s, fund({ ...ratios, longTermDebt: [0, 0, free], shortTermDebt: [0, 0, free] }), cap(1000))
  assert.equal(s.facts.find((x) => x.label === 'Nettoschulden zu EBITDA')?.value, -100 / 150)
  for (const l of ['Nettoschulden zu EBITDA', 'Beneish M-Score', 'Piotroski F-Score'])
    assert.ok(s.notes.includes(l + ': zusammengesetzt: keine Finanzschulden ausgewiesen'), l)
})

test('the "X von 8" note carries the fact ids of both numbers, so a model sentence quoting it passes the number check', () => {
  const { grossProfit: _g, ...noGp } = ratios
  const before = getLang()
  try {
    for (const lang of ['de', 'en'] as const) {
      setLang(lang)
      const s = sheet()
      const { grossProfit: _n, ...nineNoGp } = nine
      fillBalance(s, fund({ ...noGp, ...nineNoGp }), cap(1000))
      const note = s.notes.find((n) => n.startsWith('Piotroski') && /8/.test(n))
      assert.ok(note, s.notes.join('|'))
      assert.match(note, /\d+ \[\d+\] (von|of) 8 \[\d+\]/)
      const r = checkNumbers(note, s.facts, lang)
      assert.deepEqual([r.untagged, r.mismatched], [0, 0], r.text)
    }
  } finally {
    setLang(before)
  }
})

test('fillBalanceShort: at most 8 facts (9 with the M-Score threshold), the zones as notes without figures', () => {
  for (const rows of [ratios, above, { ...ratios, cfo: [-10, -20], capex: [5, 10], cash: [100, 90] }] as Partial<Record<Concept, Row>>[]) {
    const s = sheet()
    fillBalanceShort(s, fund(rows), cap(1000))
    const limit = s.facts.some((x) => x.label === 'Beneish M-Score: Prüfschwelle')
    assert.ok(s.facts.length > 0 && s.facts.length <= (limit ? 9 : 8), String(s.facts.length))
    for (const l of ['Piotroski F-Score', 'Altman Z-Score', 'Beneish M-Score', 'Liquiditätsgrad']) assert.ok(s.facts.some((x) => x.label === l), l)
    assert.ok(!s.facts.some((x) => /Zone|Reichweite/.test(x.label)))
    // The threshold fact comes exactly with the sentence that names its figure.
    assert.equal(limit, s.notes.some((n) => n.startsWith('Der M-Score liegt über der Prüfschwelle')))
  }
  const s = sheet()
  fillBalanceShort(s, fund(ratios), cap(1000))
  // Z 2.93 lies between 1.81 and 2.99, M -2.48 below -1.78.
  assert.ok(s.notes.includes('Altman Z-Score: in der Grauzone'), s.notes.join('|'))
  assert.ok(s.notes.includes('Beneish M-Score: unter der Prüfschwelle'), s.notes.join('|'))
  const high = sheet()
  fillBalanceShort(high, fund(above), cap(1000))
  assert.ok(high.notes.some((n) => n.startsWith('Der M-Score liegt über der Prüfschwelle −1,78 [')))
  const bank = sheet()
  fillBalanceShort(bank, fund(ratios, 6021), cap(1000))
  assert.deepEqual(bank.gaps, [{ what: 'Bilanz-Check', reason: 'nicht sinnvoll bei Finanzfirmen' }])
})

test('fillBalanceShort: above the threshold, a rating citing −1,78 with its id passes the number check, in German and English', () => {
  const before = getLang()
  try {
    for (const lang of ['de', 'en'] as const) {
      setLang(lang)
      const s = newSheet('rating', ['X'], 0, lang)
      fillBalanceShort(s, fund(above), cap(1000))
      const m = s.facts.find((x) => x.label === 'Beneish M-Score')!
      const limit = s.facts.find((x) => x.label === (lang === 'de' ? 'Beneish M-Score: Prüfschwelle' : 'Beneish M-Score: review threshold'))
      assert.ok(limit, lang)
      const text = lang === 'de'
        ? `Der M-Score von ${m.text} [${m.id}] liegt über der Prüfschwelle von −1,78 [${limit.id}].`
        : `The M-Score of ${m.text} [${m.id}] is above the review threshold of −1.78 [${limit.id}].`
      const c = checkNumbers(text, s.facts, lang, ALLOWED.rating, s.notes)
      assert.deepEqual([c.untagged, c.mismatched], [0, 0], c.text)
    }
  } finally {
    setLang(before)
  }
})

// A short fiscal year (10-KT) as the prior year end: the values are complete, but the pair is not a year apart.
function shortPrior(rows: Partial<Record<Concept, Row>>): Fundamentals {
  const f = fund(rows)
  const kt = '2024-06-30'
  f.yearEnds = [kt, Y1]
  for (const m of [f.annual, f.balances]) for (const vs of Object.values(m)) vs!.forEach((v, i, a) => { if (v.end === Y0) a[i] = { ...v, end: kt } })
  return f
}

test('F- and M-Score need a prior year end about one year back; otherwise a gap that says so', () => {
  for (const sc of [piotroski(shortPrior(nine)), beneish(shortPrior(flat))]) {
    assert.ok('missing' in sc, JSON.stringify(sc))
    assert.equal(sc.reason, 'Geschäftsjahr vor 2024-12-31 fehlt')
  }
  const s = sheet()
  fillBalance(s, shortPrior(ratios), cap(1000))
  for (const what of ['Piotroski F-Score', 'Beneish M-Score'])
    assert.ok(s.gaps.some((g) => g.what === what && g.reason === 'Geschäftsjahr vor 2024-12-31 fehlt'), s.gaps.map((g) => `${g.what}: ${g.reason}`).join('|'))
  // Altman needs only the newest year.
  assert.ok(s.facts.some((x) => x.label === 'Altman Z-Score'))
})

test('net debt: a missing long- or short-term debt figure counts as 0 only with a note', () => {
  const nd = 'Nettoschulden zu EBITDA'
  const zero = (s: ReturnType<typeof sheet>) => s.notes.filter((n) => n.startsWith(nd) && n.includes('als null gerechnet'))
  const noStd = sheet()
  fillBalance(noStd, fund(ratios), cap(1000))
  assert.ok(noStd.facts.some((x) => x.label === nd))
  assert.deepEqual(zero(noStd), [`${nd}: im Bericht vom 2025-02-10 keine kurzfristigen Schulden ausgewiesen, als null gerechnet`])
  assert.ok(limitList(noStd)?.includes(zero(noStd)[0]), String(limitList(noStd)))
  const { longTermDebt: _l, ...noLtdRows } = ratios
  const noLtd = sheet()
  fillBalance(noLtd, fund({ ...noLtdRows, shortTermDebt: [20, 20] }), cap(1000))
  near(noLtd.facts.find((x) => x.label === nd)?.value ?? NaN, (20 - 100) / 150)
  assert.deepEqual(zero(noLtd), [`${nd}: im Bericht vom 2025-02-10 keine langfristigen Schulden ausgewiesen, als null gerechnet`])
  const both = sheet()
  fillBalance(both, fund({ ...ratios, shortTermDebt: [20, 20] }), cap(1000))
  assert.deepEqual(zero(both), [])
  // IFRS Borrowings already hold the current part (Unilever, BHP): no current tag is no zero.
  const total = sheet()
  fillBalance(total, fund({ ...ratios, longTermDebt: [250, 250, { mark: 'substitute', meaning: 'inkl. kurzfristiger Teil', tag: 'Borrowings', includes: true }] }), cap(1000))
  near(total.facts.find((x) => x.label === nd)?.value ?? NaN, (250 - 100) / 150)
  assert.deepEqual(zero(total), [])
  // No fact, no note.
  const lost = sheet()
  fillBalance(lost, fund({ ...ratios, operatingIncome: [-500, -500] }), cap(1000))
  assert.ok(!lost.facts.some((x) => x.label === nd))
  assert.deepEqual(zero(lost), [])
  const before = getLang()
  try {
    setLang('en')
    const en = sheet()
    fillBalance(en, fund(ratios), cap(1000))
    assert.ok(en.notes.includes('Net debt to EBITDA: the report of 2025-02-10 shows no short-term debt, counted as zero'), en.notes.join('|'))
  } finally {
    setLang(before)
  }
})

test('after the current part was subtracted, the note says so instead of "inkl. kurzfristiger Teil"', () => {
  const lt = { mark: 'substitute', meaning: 'inkl. kurzfristiger Teil', tag: 'LongTermDebt', includes: true } as const
  const cur = { tag: 'LongTermDebtCurrent', mark: 'substitute', meaning: 'nur kurzfristige Kredite' } as const
  const rows = { ...ratios, longTermDebt: [250, 300, lt], shortTermDebt: [50, 50, cur] } as Partial<Record<Concept, Row>>
  const m = beneish(fund(rows))
  assert.ok('subs' in m && m.subs?.includes('longTermDebt\u0000kurzfristiger Teil abgezogen') && !m.subs.includes('longTermDebt\u0000inkl. kurzfristiger Teil'), JSON.stringify(m))
  const p = piotroski(fund({ ...nine, longTermDebt: [230, 240, lt], shortTermDebt: [20, 100, cur] }))
  assert.ok('subs' in p && p.subs?.includes('longTermDebt\u0000kurzfristiger Teil abgezogen') && !p.subs.includes('longTermDebt\u0000inkl. kurzfristiger Teil'), JSON.stringify(p))
  const s = sheet()
  fillBalance(s, fund(rows), cap(1000))
  assert.ok(s.notes.includes('Beneish M-Score: langfristige Schulden ersatzweise: kurzfristiger Teil abgezogen'), s.notes.join('|'))
  assert.ok(!s.notes.includes('Beneish M-Score: langfristige Schulden ersatzweise: inkl. kurzfristiger Teil'))
  // Net debt skips the short-term part instead, so the figure there does include it.
  assert.ok(s.notes.includes('Nettoschulden zu EBITDA: langfristige Schulden ersatzweise: inkl. kurzfristiger Teil'))
  // Without a current-debt tag nothing is subtracted and the original note stays.
  const keep = beneish(fund({ ...flat, longTermDebt: [250, 300, lt] }))
  assert.ok('subs' in keep && keep.subs?.includes('longTermDebt\u0000inkl. kurzfristiger Teil') && !keep.subs.includes('longTermDebt\u0000kurzfristiger Teil abgezogen'))
})

test('every note of the balance-sheet check passes the number check; liabilities to equity is named as such', () => {
  const before = getLang()
  try {
    for (const lang of ['de', 'en'] as const) {
      setLang(lang)
      const { longTermDebt: _l, ...noLtd } = ratios
      for (const rows of [ratios, { ...noLtd, shortTermDebt: [20, 20] as Row }]) for (const fill of [fillBalance, fillBalanceShort]) {
        const s = newSheet(fill === fillBalance ? 'balance' : 'rating', ['X'], 0, lang)
        fill(s, fund(rows), cap(1000))
        assert.ok(s.notes.some((n) => /als null gerechnet|counted as zero/.test(n)), s.notes.join('|'))
        const r = checkNumbers(s.notes.join('\n'), s.facts, lang, ALLOWED[fill === fillBalance ? 'balance' : 'rating'], s.notes)
        assert.deepEqual([r.untagged, r.mismatched], [0, 0], r.text)
      }
      const s = sheet()
      fillBalance(s, fund(ratios), cap(1000))
      const labels = s.facts.map((f) => f.label)
      assert.ok(labels.includes(lang === 'de' ? 'Verbindlichkeiten zu Eigenkapital' : 'Liabilities to equity'), labels.join('|'))
      assert.ok(!labels.some((l) => /Schulden zu Eigenkapital|Debt to equity/.test(l)))
    }
  } finally {
    setLang(before)
  }
})

test('negative net debt gets a note without figures, in the full and the short block; positive net debt gets none', () => {
  const NEG = 'Negative Nettoschulden: mehr Kasse als Finanzschulden.'
  const free = { mark: 'composed', meaning: 'keine Finanzschulden ausgewiesen', tag: 'none' } as const
  const negative = fund({ ...ratios, longTermDebt: [0, 0, free], shortTermDebt: [0, 0, free] })
  for (const fill of [fillBalance, fillBalanceShort]) {
    const s = sheet()
    fill(s, negative, cap(1000))
    assert.ok(s.notes.includes(NEG), s.notes.join('|'))
    const p = sheet()
    fill(p, fund(ratios), cap(1000))
    assert.ok(!p.notes.includes(NEG))
  }
  assert.doesNotMatch(NEG, /\d/)
  const before = getLang()
  try {
    for (const lang of ['de', 'en'] as const) {
      setLang(lang)
      const s = sheet()
      fillBalanceShort(s, negative, cap(1000))
      const note = s.notes.find((n) => /Nettoschulden: mehr|net debt: more/.test(n))
      assert.ok(note, s.notes.join('|'))
      const r = checkNumbers(note, s.facts, lang)
      assert.deepEqual([r.untagged, r.mismatched], [0, 0], r.text)
    }
  } finally {
    setLang(before)
  }
})

test('a substitute note names the part it replaces (short-term debt from the current part of long-term debt)', () => {
  const s = sheet()
  const cur = { tag: 'LongTermDebtCurrent', mark: 'substitute', meaning: 'nur kurzfristiger Teil langer Schulden' } as const
  fillBalance(s, fund({ ...ratios, shortTermDebt: [50, 50, cur] }), cap(1000))
  const note = 'Nettoschulden zu EBITDA: kurzfristige Schulden ersatzweise: nur kurzfristiger Teil langer Schulden'
  assert.ok(s.notes.includes(note), s.notes.join('|'))
  // Printed under the report by code (the model left it out in round 3b); a note taken off the sheet is not printed.
  assert.ok(limitList(s)?.includes('- ' + note), String(limitList(s)))
  s.notes.length = 0
  assert.equal(limitList(s), null)
})

test('the same limit for several figures is printed once, naming them; the sheet keeps one note each', () => {
  const s = sheet()
  const rest = 'kurzfristige Schulden ersatzweise: nur kurzfristiger Teil langer Schulden'
  for (const n of ['Nettoschulden zu EBITDA', 'Unternehmenswert zu Umsatz', 'Finanzschulden'].map((l) => `${l}: ${rest}`)) limitNote(s, n)
  limitNote(s, 'Umsatz: ersatzweise: nur Warenumsatz')
  limitNote(s, 'Bei einzelnen Firmen steht für das operative Ergebnis ersatzweise ein anderer Wert.')
  assert.equal(s.notes.length, 5)
  assert.equal(limitList(s), [
    '### Grenzen der Zahlen',
    '',
    '- Kurzfristige Schulden ersatzweise: nur kurzfristiger Teil langer Schulden (betrifft: Nettoschulden zu EBITDA, Unternehmenswert zu Umsatz, Finanzschulden)',
    '- Umsatz: ersatzweise: nur Warenumsatz',
    '- Bei einzelnen Firmen steht für das operative Ergebnis ersatzweise ein anderer Wert.'
  ].join('\n'))
  // A figure dropped from the sheet leaves the line.
  s.notes.splice(s.notes.indexOf(`Finanzschulden: ${rest}`), 1)
  assert.ok(limitList(s)?.includes('(betrifft: Nettoschulden zu EBITDA, Unternehmenswert zu Umsatz)'), String(limitList(s)))
})

test("Z′ zones 1.23 / 2.90 and its label", () => {
  // Altman (2000): 0.717 x 0.1 + 0.847 x 0.2 + 3.107 x 0.1 + 0.420 x (500 / 500) + 0.998 x 1 = 1.9698; no market value needed.
  const adr: MarketCap | { what: string; reason: string } = { what: 'Börsenwert', reason: 'Börsenwert nicht sicher: Verhältnis von gehandeltem Papier zu Aktie unbekannt' }
  const z = altman(fund(alt), adr, true)
  near(num(z), 1.9698)
  assert.equal(z.variant, 'z1')
  // Only manufacturers change: everyone else keeps Z'' with book equity.
  assert.equal(altman(fund(alt, 7372), adr, true).variant, 'z2')
  const s = sheet()
  fillBalance(s, fund(ratios), adr, false, true)
  const label = 'Altman Z-Score (Buchwert statt Börsenwert)'
  near(s.facts.find((x) => x.label === label)!.value, 1.9698)
  assert.equal(s.facts.find((x) => x.label === 'Altman Z mit Buchwert: Gefahrenzone unter')?.value, 1.23)
  assert.equal(s.facts.find((x) => x.label === 'Altman Z mit Buchwert: sichere Zone ab')?.value, 2.9)
  assert.ok(!s.gaps.some((g) => g.what.startsWith('Altman')), JSON.stringify(s.gaps))
  const short = sheet()
  fillBalanceShort(short, fund(ratios), adr, true)
  assert.ok(short.notes.includes(`${label}: in der Grauzone`), short.notes.join('|'))
  for (const l of [label, 'Altman Z mit Buchwert: Gefahrenzone unter', 'Altman Z mit Buchwert: sichere Zone ab']) assert.ok(!/\d/.test(l), l)
  // Without the ADR flag a manufacturer without a market value still has no score.
  assert.ok('missing' in altman(fund(alt), adr))
})

test('long-term debt without its current part: of two short-term items only that part is taken out', () => {
  const lt = { tag: 'LongTermDebt', includes: true }
  const two = { tag: 'CommercialPaper+LongTermDebtCurrent', mark: 'composed', part: 50 } as const
  const one = { tag: 'LongTermDebtCurrent' }
  near(num(beneish(fund({ ...flat, longTermDebt: [250, 300, lt], shortTermDebt: [80, 80, two] }))), num(beneish(fund({ ...flat, longTermDebt: [250, 300, lt], shortTermDebt: [50, 50, one] }))))
})

test('netDebtOf: the current part counts once (HPE), missing debt or cash is null, never zero', () => {
  const only = (rows: Partial<Record<Concept, Row>>) => netDebtOf(fund(rows), Y1)
  const total = { tag: 'LongTermDebt', includes: true }
  const part = { tag: 'LongTermDebtCurrent' }
  assert.equal(only({ longTermDebt: [0, 300, total], shortTermDebt: [0, 50, part], cash: [0, 100] }), 200)
  assert.equal(only({ longTermDebt: [0, 250, { ...total, includes: false }], shortTermDebt: [0, 50, part], cash: [0, 100], securities: [0, 30] }), 170)
  // Commercial paper 30 plus the current part 50: only the 50 are in the total already.
  const two = { tag: 'CommercialPaper+LongTermDebtCurrent', mark: 'composed', part: 50 } as const
  assert.equal(only({ longTermDebt: [0, 300, total], shortTermDebt: [0, 80, two], cash: [0, 100] }), 230)
  assert.equal(only({ longTermDebt: [0, 250, { ...total, includes: false }], shortTermDebt: [0, 80, two], cash: [0, 100] }), 230)
  // Not known whether the total holds the current part: it did in 307 of 330 cases measured.
  assert.equal(only({ longTermDebt: [0, 300, { tag: 'LongTermDebt' }], shortTermDebt: [0, 80, two], cash: [0, 100] }), 230)
  assert.equal(only({ longTermDebt: [0, 250, { tag: 'LongTermDebtNoncurrent' }], shortTermDebt: [0, 80, two], cash: [0, 100] }), 230)
  assert.equal(only({ shortTermDebt: [0, 50], cash: [0, 100] }), -50)
  assert.equal(only({ cash: [0, 100] }), null)
  assert.equal(only({ longTermDebt: [0, 250] }), null)
})

test('all debt: the current part of long-term debt counts once, however the firm states its short-term debt', () => {
  const row = (val: number) => ({ units: { USD: [{ end: Y1, val, accn: 'a', form: '10-K', filed: '2025-02-10' }] } })
  const debt = (items: Record<string, number>) => {
    const f = normalize({ cik: '1', name: 'X', sic: 3571, facts: { 'us-gaap': Object.fromEntries(Object.entries({ Assets: 1000, CashAndCashEquivalentsAtCarryingValue: 0, LongTermDebt: 300, ...items }).map(([k, v]) => [k, row(v)])) } }, Date.parse('2025-06-01T12:00:00Z') / 1000) as Fundamentals
    return netDebtOf(f, Y1)
  }
  // 300 long-term, 50 of it due soon. Undecided, LongTermDebt counts as the total (307 of 330 cases measured at the SEC).
  assert.equal(debt({ LongTermDebtCurrent: 50 }), 300)
  assert.equal(debt({ LongTermDebtCurrent: 50, CommercialPaper: 30 }), 330)
  assert.equal(debt({ LongTermDebtCurrent: 50, DebtCurrent: 80 }), 330)
  // Decided against a total: only the current part is in it, the other 30 are not.
  assert.equal(debt({ LongTermDebtCurrent: 50, DebtCurrent: 80, DebtInstrumentCarryingAmount: 330 }), 330)
  // Without the part nothing can be taken out.
  assert.equal(debt({ DebtCurrent: 80 }), 380)
})
