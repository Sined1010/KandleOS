// Turns a SEC companyfacts answer plus a cut-off date into uniform company figures. Every later score reads only
// this, so anything the SEC sends is checked here and what cannot be trusted is dropped (design 2026-12-13).
import { asOfDay, type Gap } from '../analysis/asof.ts'
import type { SecCompany } from '../../data/sec/company.ts'
import { msg, t } from '../i18n.ts'
import { isObj } from '../types.ts'
import { CONCEPT_TAGS, CONCEPTS_BY, conceptTags, CONTRACT_REVENUE, DEBT_TAGS_BY, IFRS_OWN_SHARES, INTEREST_TAGS_BY, LENDER_REVENUE, MARKET_REVENUE, STOCKS, TOTAL_DEBT_TAGS_BY, type Concept, type Taxonomy } from './concepts.ts'

export { CONCEPT_TAGS, type Concept, type Taxonomy }
export type Mark = 'exact' | 'substitute' | 'composed'
export type SecValue = {
  value: number
  start?: string
  end: string
  filed: string
  form: string
  accn: string
  tag: string
  mark: Mark
  meaning?: string
  /** The same figure one year earlier, from the same report. */
  prior?: number
  /** dilutedShares only: this year's count divided by last year's, both from the newest report that names both years. */
  yoy?: number
  /** LongTermDebt only: whether the figure holds the current part, decided against a total-debt tag; absent = not decidable. */
  includesCurrent?: boolean
  /** Short-term debt: its share that is the current part of long-term debt; absent = not stated. */
  currentPart?: number
}
export interface Fundamentals {
  cik: string
  name: string
  sic: number | null
  /** The one taxonomy all figures come from (besides dei). */
  taxonomy: Taxonomy
  currency: string
  asOf: number
  lastReport: { form: string; end: string; filed: string } | null
  /** The newest annual report (10-K, 20-F, 40-F) in the facts known at the cut-off: its year end, filing day and form. */
  lastAnnual: { end: string; filed: string; form: string } | null
  yearEnds: string[]
  annual: Partial<Record<Concept, SecValue[]>>
  balances: Partial<Record<Concept, SecValue[]>>
  latest: Partial<Record<Concept, SecValue>>
  notReported: Partial<Record<Concept, string[]>>
}

export type RawFact = { start?: string; end: string; val: number; accn: string; form: string; filed: string; unit: string }
type Fact = RawFact
type Part = { tag: string; fact: Fact; sign: 1 | -1 }
type Cand = { sv: SecValue; unit: string; rank: number; order: number; parts: Part[] }

const NY = 'America/New_York'
const DAY = 86400000
const TAIL = 3 * DAY // a fiscal year end may differ by a few days between tags and reports
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
const ms = (d: string): number => Date.parse(d)
const spanDays = (a: string, b: string): number => Math.round((ms(b) - ms(a)) / DAY)
const isYear = (f: { start?: string; end: string }): boolean => !!f.start && spanDays(f.start, f.end) >= 350 && spanDays(f.start, f.end) <= 380
const ANNUAL_FORM = /^(10-K|20-F|40-F)/
// Proxy statements repeat year-long figures without their scale (Schwab); 10-Qs give a year's dates to a quarter's figure (EOG).
const YEAR_FORM = /^(10-K|20-F|40-F|8-K|6-K)/

export const knownAt = (filed: string, asOf: number): boolean => asOfDay(asOf, NY) > filed
export const isFinance = (sic: number | null): boolean => sic !== null && sic >= 6000 && sic <= 6799
/** Banks, other lenders and insurers: their contract revenue is only fees. */
const isLender = (sic: number | null): boolean => isFinance(sic) && (sic! <= 6199 || (sic! >= 6300 && sic! <= 6499))

export function atYear(f: Fundamentals, c: Concept, end: string): SecValue | null {
  return [...(f.annual[c] ?? []), ...(f.balances[c] ?? [])].find((v) => Math.abs(ms(v.end) - ms(end)) <= TAIL) ?? null
}

export const yearsBack = (a: string, b: string): number => (ms(a) - ms(b)) / (365.25 * DAY)
/** The year end `n` years before `end` (within a month), by date, never by array position. */
export const back = (f: Fundamentals, end: string, n: number): string | undefined => f.yearEnds.find((e) => Math.abs(yearsBack(end, e) - n) <= 30 / 365.25)

/** One value per period and unit: the one filed last. */
function bestPerPeriod(facts: Fact[]): Fact[] {
  const m = new Map<string, Fact>()
  for (const f of facts) {
    const k = `${f.start ?? ''}|${f.end}|${f.unit}`
    const o = m.get(k)
    if (!o || f.filed > o.filed || (f.filed === o.filed && f.accn > o.accn)) m.set(k, f)
  }
  return [...m.values()]
}

/** The checked facts of one tag known at the cut-off, of every form and period length. */
function checkedFacts(tags: unknown, tag: string, asOf: number): RawFact[] {
  const units = isObj(tags) && isObj(tags[tag]) && isObj(tags[tag].units) ? tags[tag].units : null
  const out: RawFact[] = []
  for (const [unit, arr] of Object.entries(units ?? {})) {
    if (!Array.isArray(arr)) continue
    for (const x of arr) {
      if (!isObj(x) || typeof x.val !== 'number' || !Number.isFinite(x.val)) continue
      if (!isDate(x.end) || !isDate(x.filed) || (x.start !== undefined && !isDate(x.start))) continue
      if (typeof x.accn !== 'string' || typeof x.form !== 'string' || !knownAt(x.filed, asOf)) continue
      out.push({ ...(x.start ? { start: x.start as string } : {}), end: x.end, val: x.val, accn: x.accn, form: x.form, filed: x.filed, unit })
    }
  }
  return out
}

/** Raw facts of one tag (any form, any period length) known at the cut-off; the quarterly review reads them itself. */
export const readFacts = (c: SecCompany, tx: Taxonomy | 'dei', tag: string, asOf: number): RawFact[] =>
  checkedFacts(isObj(c.facts) ? c.facts[tx] : undefined, tag, asOf)

export function normalize(c: SecCompany, asOf: number): Fundamentals | Gap {
  const what = t('Firmendaten')
  const all = isObj(c.facts) ? c.facts : {}
  // The checked facts of one tag known at the cut-off, without the stray year-long ones of other filings.
  const factsOf = (tags: unknown, tag: string): Fact[] => checkedFacts(tags, tag, asOf).filter((f) => !isYear(f) || YEAR_FORM.test(f.form))
  const newestOf = (fs: Fact[]): string => fs.reduce((m, f) => (f.end > m ? f.end : m), '')
  // One taxonomy per firm, never mixed: the one whose annual balance sheet is newest (firms move from us-gaap to IFRS).
  let taxonomy: Taxonomy | undefined
  let taxEnd = ''
  for (const tx of ['us-gaap', 'ifrs-full'] as const) {
    const e = newestOf(factsOf(all[tx], 'Assets').filter((f) => ANNUAL_FORM.test(f.form)))
    if (e > taxEnd) [taxonomy, taxEnd] = [tx, e]
  }
  if (!taxonomy) return { what, reason: t('Keine Jahreszahlen bei der SEC') }
  const tx = taxonomy
  const financeGaap = tx === 'us-gaap' && isFinance(c.sic)

  const raw = new Map<string, Fact[]>() // tag -> facts known at the cut-off
  for (const tags of [all[tx], all.dei]) {
    for (const tag of conceptTags(tx)) {
      const fs = factsOf(tags, tag)
      if (fs.length) raw.set(tag, [...(raw.get(tag) ?? []), ...fs])
    }
  }
  // A declared dividend below half of the paid one in the same report is a side item (Prologis: 0.03 beside 4.04).
  const paid = raw.get('CommonStockDividendsPerShareCashPaid') ?? []
  const declared = raw.get('CommonStockDividendsPerShareDeclared') ?? []
  raw.set('CommonStockDividendsPerShareDeclared', declared.filter((d) =>
    !paid.some((p) => p.accn === d.accn && p.start === d.start && p.end === d.end && p.unit === d.unit && d.val < p.val / 2)))
  const best = new Map<string, Fact[]>()
  const bestOf = (tag: string): Fact[] => {
    let b = best.get(tag)
    if (!b) best.set(tag, (b = bestPerPeriod(raw.get(tag) ?? [])))
    return b
  }

  const priorFor = (p: Part): number | undefined => {
    const { fact: f } = p
    if (!f.start) return undefined
    const want = ms(f.start) - DAY
    return (raw.get(p.tag) ?? []).find(
      (o) => o.accn === f.accn && o.unit === f.unit && isYear(o) && Math.abs(ms(o.end) - want) <= 8 * DAY && o.end !== f.end
    )?.val
  }

  // All usable values of one concept, flows (year-long periods) or stocks (one day), money in `unit` only.
  const cands = (concept: Concept, unit?: string): Cand[] => {
    const total = concept === 'revenue' && financeGaap
    const def = total ? (isLender(c.sic) ? LENDER_REVENUE : MARKET_REVENUE) : CONCEPTS_BY[tx][concept]
    const flow = !STOCKS.has(concept)
    const unitOk = (u: string): boolean => (concept === 'shares' || concept === 'dilutedShares' ? u === 'shares' : concept === 'dividendPerShare' || concept === 'epsDiluted' ? u === `${unit}/shares` : unit ? u === unit : u !== 'shares')
    const fits = (f: Fact): boolean => unitOk(f.unit) && (flow ? isYear(f) : !f.start)
    const out: Cand[] = []
    const same = (tag: string, f: Fact) => (raw.get(tag) ?? []).find((o) => o.start === f.start && o.end === f.end && o.unit === f.unit && o.accn === f.accn)
    // A later 10-Q may repeat one part alone (General Mills): the newest report with all parts counts while the figure is the same.
    const withAll = (tag: string, f: Fact, rest: readonly string[]) =>
      (raw.get(tag) ?? [])
        .filter((o) => o.start === f.start && o.end === f.end && o.unit === f.unit && o.val === f.val && rest.every((r) => same(r, o)))
        .reduce((a, b) => (!a || b.filed > a.filed ? b : a), undefined as Fact | undefined) ?? f
    def.tags.forEach((d, order) => {
      for (const f of bestOf(d.tag)) {
        if (!fits(f)) continue
        // Outside 0..value it is a slip, or no part of this figure.
        const part = concept === 'shortTermDebt' ? same('LongTermDebtCurrent', withAll(d.tag, f, ['LongTermDebtCurrent']))?.val : undefined
        out.push({
          sv: {
            value: f.val, ...(f.start ? { start: f.start } : {}), end: f.end, filed: f.filed, form: f.form, accn: f.accn, tag: d.tag, mark: d.kind, ...(d.meaning ? { meaning: d.meaning } : {}),
            ...(part !== undefined && part >= 0 && part <= f.val ? { currentPart: part } : {})
          },
          unit: f.unit, rank: d.kind !== 'exact' ? 2 : total ? Math.min(order / 2, 1) : 0, order, parts: [{ tag: d.tag, fact: f, sign: 1 }]
        })
      }
    })
    ;(def.composed ?? []).forEach((cp, ri) => {
      const minus = cp.minus ?? []
      const rest = [...cp.plus.slice(1), ...minus]
      for (const newest of bestOf(cp.plus[0])) {
        if (!fits(newest)) continue
        // Short-term debt only: elsewhere an older report may hold a slipped tag (Nike's equity of 2016).
        const f0 = concept === 'shortTermDebt' ? withAll(cp.plus[0], newest, rest) : newest
        // The borrowings hold the commercial paper, so where they are stated only they count.
        // shortcut: ConEd states 0 borrowings beside its paper, which then is missing; add a rule when more firms do.
        if (cp.plus[0] === 'CommercialPaper' && same('ShortTermBorrowings', f0)) continue
        const parts: Part[] = [{ tag: cp.plus[0], fact: f0, sign: 1 }]
        for (const [tags, sign] of [[cp.plus.slice(1), 1], [minus, -1]] as const) {
          for (const tag of tags) {
            // the same filing as the first part, so a figure is never mixed with a restated one
            const f = same(tag, f0)
            if (f) parts.push({ tag, fact: f, sign })
          }
        }
        if (parts.length !== cp.plus.length + minus.length) continue
        // One item under both tags (T-Mobile), or a slip below zero (Exelon 2019).
        // shortcut: borrowings that already hold the current part under another amount count it twice; no firm measured does so without DebtCurrent, which wins.
        if (concept === 'shortTermDebt' && (parts[0].fact.val === parts[1].fact.val || parts.some((p) => p.fact.val < 0))) continue
        const last = parts.reduce((a, b) => (b.fact.filed > a.fact.filed ? b : a))
        out.push({
          sv: {
            value: parts.reduce((s, p) => s + p.sign * p.fact.val, 0), ...(f0.start ? { start: f0.start } : {}), end: f0.end,
            filed: last.fact.filed, form: last.fact.form, accn: last.fact.accn,
            tag: parts.map((p, i) => (p.sign < 0 ? '-' : i ? '+' : '') + p.tag).join(''), mark: 'composed', ...(cp.meaning ? { meaning: cp.meaning } : {}),
            ...(concept === 'shortTermDebt' ? { currentPart: parts.find((p) => p.tag === 'LongTermDebtCurrent')?.fact.val } : {})
          },
          unit: f0.unit, rank: 1 + ri / 2, order: def.tags.length + ri, parts
        })
      }
    })
    return out
  }
  const better = (a: Cand, b: Cand): boolean =>
    a.rank !== b.rank ? a.rank < b.rank : a.sv.filed !== b.sv.filed ? a.sv.filed > b.sv.filed : a.order < b.order
  const pick = (cs: Cand[]): Cand | undefined => cs.reduce<Cand | undefined>((a, b) => (!a || better(b, a) ? b : a), undefined)
  const near = (cs: Cand[], end: string): Cand | undefined => pick(cs.filter((x) => Math.abs(ms(x.sv.end) - ms(end)) <= TAIL))
  const withPrior = (x: Cand): SecValue => {
    const ps = x.parts.map((p) => priorFor(p))
    return ps.every((v): v is number => v !== undefined) ? { ...x.sv, prior: ps.reduce((s, v, i) => s + x.parts[i].sign * v, 0) } : x.sv
  }

  // A split restates old counts in later reports, so a ratio never mixes two reports: the newest one naming both years decides.
  // Beyond 50 times one of the two is in another scale (American Tower: thousands); real growth reached 13 times (AIG).
  const yoyOf = (x: SecValue): number | undefined => {
    const hits = (raw.get(x.tag) ?? []).filter((f) => f.unit === 'shares' && isYear(f) && Math.abs(ms(f.end) - ms(x.end)) <= TAIL).sort((a, b) => (a.filed < b.filed ? 1 : a.filed > b.filed ? -1 : 0))
    for (const f of hits) {
      const p = priorFor({ tag: x.tag, fact: f, sign: 1 })
      const r = p ? f.val / p : 0
      if (r > 1 / 50 && r < 50) return r
    }
    return undefined
  }

  // A finance firm's revenue below its contract revenue for the same period is only a part itself (BlackRock: 12.8 of 20.4 billion):
  // the contract figure replaces it; for a lender or insurer that one is a part too, so there is none.
  const wholeRevenue = (x: Cand, cs: Cand[]): Cand | undefined => {
    if (CONTRACT_REVENUE.includes(x.sv.tag)) return x
    const larger = CONTRACT_REVENUE.some((tag) => bestOf(tag).some((f) => f.start === x.sv.start && f.end === x.sv.end && f.unit === x.unit && f.val > x.sv.value))
    // A lender's candidates hold no contract tag.
    return larger ? pick(cs.filter((o) => CONTRACT_REVENUE.includes(o.sv.tag) && o.sv.start === x.sv.start && o.sv.end === x.sv.end && o.sv.value > x.sv.value)) : x
  }

  // No debt tag with a value and no interest at a year end, but a balance sheet: zero debt, marked as composed.
  const debtFree = (e: string, assets: Cand[]): SecValue | undefined => {
    const a = near(assets, e)
    const used = (tags: readonly string[]): boolean =>
      tags.some((tag) => (raw.get(tag) ?? []).some((x) => x.unit === currency && x.val !== 0 && Math.abs(ms(x.end) - ms(e)) <= TAIL))
    if (!a || used(DEBT_TAGS_BY[tx]) || used(INTEREST_TAGS_BY[tx])) return undefined
    return { value: 0, end: e, filed: a.sv.filed, form: a.sv.form, accn: a.sv.accn, tag: 'NoDebtTag', mark: 'composed', meaning: msg('keine Finanzschulden ausgewiesen') }
  }

  // LongTermDebt is sometimes the non-current figure and sometimes the total: compare with a total-debt tag at the same date.
  const settleLtd = (x: SecValue, std: SecValue | undefined): SecValue => {
    // IFRS Borrowings is the total by definition, so it holds every current borrowing.
    if (tx === 'ifrs-full' && x.tag === 'Borrowings') return { ...x, includesCurrent: true }
    if (x.tag !== 'LongTermDebt') return x
    const total = TOTAL_DEBT_TAGS_BY[tx].flatMap((tag) => bestOf(tag).filter((f) => !f.start && f.unit === currency && Math.abs(ms(f.end) - ms(x.end)) <= TAIL))[0]
    const cur = std && (std.tag === 'DebtCurrent' || std.tag === 'LongTermDebtCurrent') ? std.value : std?.currentPart
    if (!total || cur === undefined) return x
    const includes = Math.abs(total.val - x.value) < Math.abs(total.val - (x.value + cur))
    return { ...x, includesCurrent: includes, meaning: includes ? x.meaning : msg('ohne kurzfristigen Teil') }
  }

  const newest = (cs: Cand[]): Cand | undefined => cs.reduce<Cand | undefined>((a, b) => (!a || b.sv.end > a.sv.end || (b.sv.end === a.sv.end && better(b, a)) ? b : a), undefined)
  // The currency is the unit of the newest annual balance sheet (ASML reports us-gaap in euros); with two units there
  // (TSMC adds US dollars to its own) the one with more years wins.
  const allAnnual = (raw.get('Assets') ?? []).filter((f) => ANNUAL_FORM.test(f.form))
  const years = (u: string): number => new Set(allAnnual.filter((f) => f.unit === u).map((f) => f.end)).size
  const lastUnits = new Set(allAnnual.filter((f) => ms(taxEnd) - ms(f.end) <= TAIL).map((f) => f.unit))
  const currency = [...lastUnits].sort((a, b) => years(b) - years(a) || a.localeCompare(b))[0]

  const assets = cands('assets', currency)
  const top = newest(assets)
  const yearEnds: string[] = []
  // Any annual report counts, even when a later 10-Q repeated the same balance sheet.
  const annualAssets = allAnnual.filter((f) => f.unit === currency)
  for (const end of [...new Set(annualAssets.map((f) => f.end))].sort()) {
    const prev = yearEnds.at(-1)
    if (!prev || ms(end) - ms(prev) > TAIL) yearEnds.push(end)
  }
  if (!top || !yearEnds.length) return { what, reason: t('Keine Jahreszahlen bei der SEC') }
  const lastReport = { form: top.sv.form, end: top.sv.end, filed: top.sv.filed }

  const annual: Fundamentals['annual'] = {}
  const balances: Fundamentals['balances'] = {}
  const latest: Fundamentals['latest'] = {}
  const notReported: Fundamentals['notReported'] = {}
  const reportEnds = yearEnds.some((e) => Math.abs(ms(e) - ms(lastReport.end)) <= TAIL) ? yearEnds : [...yearEnds, lastReport.end]
  for (const concept of Object.keys(CONCEPTS_BY[tx]) as Concept[]) {
    if (concept === 'shares') continue
    const cs = cands(concept, currency)
    if (!STOCKS.has(concept)) {
      const vals = yearEnds.flatMap((e) => {
        const hit = near(cs, e)
        const x = hit && concept === 'revenue' && financeGaap ? wholeRevenue(hit, cs) : hit
        if (!x) return []
        const y = concept === 'dilutedShares' ? yoyOf(x.sv) : undefined
        return [{ ...withPrior(x), ...(y !== undefined ? { yoy: y } : {}) }]
      })
      if (vals.length) annual[concept] = vals
      continue
    }
    const settle = (x: SecValue | undefined, e: string): SecValue | undefined =>
      x && concept === 'longTermDebt' ? settleLtd(x, near(cands('shortTermDebt', currency), e)?.sv) : x
    const debt = concept === 'longTermDebt' || concept === 'shortTermDebt'
    // Debt-free only at fiscal year ends: 10-Qs tag their debt differently, so no debt tag there proves nothing.
    const at = (e: string): SecValue | undefined => settle(near(cs, e)?.sv, e) ?? (debt && yearEnds.some((y) => Math.abs(ms(y) - ms(e)) <= TAIL) ? debtFree(e, assets) : undefined)
    const vals = yearEnds.flatMap((e) => { const x = at(e); return x ? [x] : [] })
    if (vals.length) balances[concept] = vals
    const now = at(lastReport.end)
    if (now) latest[concept] = now
    const missing = reportEnds.filter((e) => !at(e))
    if (missing.length) notReported[concept] = missing
  }
  // A share count from before the last annual report, or for an older year, is never used silently.
  const newestEnd = yearEnds[yearEnds.length - 1]
  const lastFiling = annualAssets.filter((f) => Math.abs(ms(f.end) - ms(newestEnd)) <= TAIL).reduce((m, f) => (f.filed > m.filed ? f : m))
  const annualFiled = lastFiling.filed
  const covers = cands('shares')
  const cover = newest(covers)
  // shortcut: `previous` may be years old, so a real 5x+ change since then with an average in the wrong scale takes that average; add an age limit if a firm shows it.
  const previous = cover && newest(covers.filter((x) => x.sv.end < cover.sv.end))
  const lastDiluted = annual.dilutedShares?.at(-1)
  const diluted = lastDiluted && Math.abs(ms(lastDiluted.end) - ms(newestEnd)) <= TAIL ? lastDiluted : undefined
  const far = (a: number, b: number): boolean => b > 0 && (a / b < 0.2 || a / b > 5)
  // A digit slip (Alibaba) is off from both average and previous count; splits stay within 5x, MCD's average is in millions.
  const slip = !!cover && !!diluted && far(cover.sv.value, diluted.value) && (!previous || far(cover.sv.value, previous.sv.value))
  // An IFRS cover may count the firm's own shares: SAP states the issued count, Nokia more than the same report has in circulation.
  // shortcut: a firm that tags neither (BAT) keeps its cover; add a rule when another tag shows it.
  const sameReport = (tag: string, unit: (u: string) => boolean): Fact[] =>
    cover && tx === 'ifrs-full' ? factsOf(all[tx], tag).filter((o) => !o.start && o.end === cover.sv.end && o.accn === cover.sv.accn && unit(o.unit)) : []
  const isShares = (u: string): boolean => u === 'shares'
  const sameCount = (v: number): boolean => Math.abs(v / cover!.sv.value - 1) <= 0.001 // SAP states its issued count in millions
  const fresh = !!cover && cover.sv.filed >= annualFiled && !slip
  const counts = sameReport(IFRS_OWN_SHARES.inCirculation, isShares)
  // Nokia holds a few percent; far below the cover is another scale (thousands), not a count.
  const inCirculation = counts.find((o) => o.val < cover!.sv.value && o.val >= cover!.sv.value * 0.8 && !sameCount(o.val))
  // The amount says nothing about how many own shares: as many in circulation as on the cover means the cover is right.
  // The average taken instead must be a count near the cover, not one in another scale (MCD tags millions).
  const withOwn = fresh && !!diluted && diluted.value <= cover!.sv.value && diluted.value >= cover!.sv.value * 0.8 && !counts.some((o) => sameCount(o.val)) && sameReport(IFRS_OWN_SHARES.held, (u) => !isShares(u)).some((o) => o.val !== 0) &&
    sameReport(IFRS_OWN_SHARES.issued, isShares).some((o) => sameCount(o.val))
  // shortcut: without an average to take instead the cover stays as before (a few percent high); mark it when a firm shows it.
  if (fresh && (inCirculation || !withOwn || !diluted))
    latest.shares = inCirculation ? { ...cover!.sv, value: inCirculation.val, tag: IFRS_OWN_SHARES.inCirculation } : cover!.sv
  else if (diluted) {
    const { prior: _p, yoy: _y, ...rest } = diluted
    const meaning = withOwn ? msg('gewichteter Durchschnitt, das Deckblatt zählt eigene Aktien mit') : msg('gewichteter Durchschnitt statt Stand am Stichtag')
    latest.shares = { ...rest, mark: 'substitute', meaning }
  } else notReported.shares = [newestEnd]

  return {
    cik: c.cik, name: c.name, sic: c.sic, taxonomy: tx, currency, asOf, lastReport, lastAnnual: { end: newestEnd, filed: annualFiled, form: lastFiling.form },
    yearEnds, annual, balances, latest, notReported
  }
}
