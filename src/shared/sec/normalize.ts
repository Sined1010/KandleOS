// Turns a SEC companyfacts answer plus a cut-off date into uniform company figures. Every later score reads only
// this, so anything the SEC sends is checked here and what cannot be trusted is dropped (design 2026-12-13).
import { asOfDay, type Gap } from '../analysis/asof.ts'
import type { SecCompany } from '../../data/sec/company.ts'
import { msg, t } from '../i18n.ts'
import { CONCEPT_TAGS, CONCEPTS, DEBT_TAGS, INTEREST_TAGS, STOCKS, TOTAL_DEBT_TAGS, type Concept } from './concepts.ts'

export { CONCEPT_TAGS, type Concept }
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
  /** LongTermDebt only: whether the figure holds the current part, decided against a total-debt tag; absent = not decidable. */
  includesCurrent?: boolean
}
export interface Fundamentals {
  cik: string
  name: string
  sic: number | null
  currency: string
  asOf: number
  lastReport: { form: string; end: string; filed: string } | null
  /** The newest annual report (10-K, 20-F, 40-F) known at the cut-off: its year end and when it was filed. */
  lastAnnual: { end: string; filed: string } | null
  yearEnds: string[]
  annual: Partial<Record<Concept, SecValue[]>>
  balances: Partial<Record<Concept, SecValue[]>>
  latest: Partial<Record<Concept, SecValue>>
  notReported: Partial<Record<Concept, string[]>>
}

type Fact = { start?: string; end: string; val: number; accn: string; form: string; filed: string; unit: string }
type Part = { tag: string; fact: Fact; sign: 1 | -1 }
type Cand = { sv: SecValue; unit: string; rank: number; order: number; parts: Part[] }

const NY = 'America/New_York'
const DAY = 86400000
const TAIL = 3 * DAY // a fiscal year end may differ by a few days between tags and reports
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
const ms = (d: string): number => Date.parse(d)
const spanDays = (a: string, b: string): number => Math.round((ms(b) - ms(a)) / DAY)
const isYear = (f: { start?: string; end: string }): boolean => !!f.start && spanDays(f.start, f.end) >= 350 && spanDays(f.start, f.end) <= 380
const ANNUAL_FORM = /^(10-K|20-F|40-F)/

export const knownAt = (filed: string, asOf: number): boolean => asOfDay(asOf, NY) > filed
export const isFinance = (sic: number | null): boolean => sic !== null && sic >= 6000 && sic <= 6799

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

export function normalize(c: SecCompany, asOf: number): Fundamentals | Gap {
  const what = t('Firmendaten')
  const all = isObj(c.facts) ? c.facts : {}
  const gaap = isObj(all['us-gaap']) ? all['us-gaap'] : null
  if (!gaap) return { what, reason: isObj(all['ifrs-full']) ? t('Auslandsfirma (IFRS) – folgt in Teil 2-2') : t('Keine Jahreszahlen bei der SEC') }

  const raw = new Map<string, Fact[]>() // tag -> facts known at the cut-off
  for (const tags of [gaap, all.dei]) {
    if (!isObj(tags)) continue
    for (const tag of CONCEPT_TAGS) {
      const units = isObj(tags[tag]) && isObj(tags[tag].units) ? tags[tag].units : null
      if (!units) continue
      for (const [unit, arr] of Object.entries(units)) {
        if (!Array.isArray(arr)) continue
        for (const x of arr) {
          if (!isObj(x) || typeof x.val !== 'number' || !Number.isFinite(x.val)) continue
          if (!isDate(x.end) || !isDate(x.filed) || (x.start !== undefined && !isDate(x.start))) continue
          if (typeof x.accn !== 'string' || typeof x.form !== 'string' || !knownAt(x.filed, asOf)) continue
          const list = raw.get(tag) ?? []
          list.push({ ...(x.start ? { start: x.start as string } : {}), end: x.end, val: x.val, accn: x.accn, form: x.form, filed: x.filed, unit })
          raw.set(tag, list)
        }
      }
    }
  }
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
    const def = CONCEPTS[concept]
    const flow = !STOCKS.has(concept)
    const unitOk = (u: string): boolean => (concept === 'shares' || concept === 'dilutedShares' ? u === 'shares' : unit ? u === unit : u !== 'shares')
    const fits = (f: Fact): boolean => unitOk(f.unit) && (flow ? isYear(f) : !f.start)
    const out: Cand[] = []
    def.tags.forEach((d, order) => {
      for (const f of bestOf(d.tag)) {
        if (!fits(f)) continue
        out.push({
          sv: { value: f.val, ...(f.start ? { start: f.start } : {}), end: f.end, filed: f.filed, form: f.form, accn: f.accn, tag: d.tag, mark: d.kind, ...(d.meaning ? { meaning: d.meaning } : {}) },
          unit: f.unit, rank: d.kind === 'exact' ? 0 : 2, order, parts: [{ tag: d.tag, fact: f, sign: 1 }]
        })
      }
    })
    ;(def.composed ?? []).forEach((cp, ri) => {
      const minus = cp.minus ?? []
      for (const f0 of bestOf(cp.plus[0])) {
        if (!fits(f0)) continue
        const parts: Part[] = [{ tag: cp.plus[0], fact: f0, sign: 1 }]
        for (const [tags, sign] of [[cp.plus.slice(1), 1], [minus, -1]] as const) {
          for (const tag of tags) {
            // the same filing as the first part, so a figure is never mixed with a restated one
            const f = (raw.get(tag) ?? []).find((o) => o.start === f0.start && o.end === f0.end && o.unit === f0.unit && o.accn === f0.accn)
            if (f) parts.push({ tag, fact: f, sign })
          }
        }
        if (parts.length !== cp.plus.length + minus.length) continue
        const last = parts.reduce((a, b) => (b.fact.filed > a.fact.filed ? b : a))
        out.push({
          sv: {
            value: parts.reduce((s, p) => s + p.sign * p.fact.val, 0), ...(f0.start ? { start: f0.start } : {}), end: f0.end,
            filed: last.fact.filed, form: last.fact.form, accn: last.fact.accn,
            tag: parts.map((p, i) => (p.sign < 0 ? '-' : i ? '+' : '') + p.tag).join(''), mark: 'composed', ...(cp.meaning ? { meaning: cp.meaning } : {})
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

  // No debt tag with a value and no interest at a year end, but a balance sheet: zero debt, marked as composed.
  const debtFree = (e: string, assets: Cand[]): SecValue | undefined => {
    const a = near(assets, e)
    const used = (tags: readonly string[]): boolean =>
      tags.some((tag) => (raw.get(tag) ?? []).some((x) => x.unit === currency && x.val !== 0 && Math.abs(ms(x.end) - ms(e)) <= TAIL))
    if (!a || used(DEBT_TAGS) || used(INTEREST_TAGS)) return undefined
    return { value: 0, end: e, filed: a.sv.filed, form: a.sv.form, accn: a.sv.accn, tag: 'NoDebtTag', mark: 'composed', meaning: msg('keine Finanzschulden ausgewiesen') }
  }

  // LongTermDebt is sometimes the non-current figure and sometimes the total: compare with a total-debt tag at the same date.
  const settleLtd = (x: SecValue, std: SecValue | undefined): SecValue => {
    if (x.tag !== 'LongTermDebt') return x
    const total = TOTAL_DEBT_TAGS.flatMap((tag) => bestOf(tag).filter((f) => !f.start && f.unit === currency && Math.abs(ms(f.end) - ms(x.end)) <= TAIL))[0]
    const cur = std && (std.tag === 'DebtCurrent' || std.tag === 'LongTermDebtCurrent') ? std.value : undefined
    if (!total || cur === undefined) return x
    const includes = Math.abs(total.val - x.value) < Math.abs(total.val - (x.value + cur))
    return { ...x, includesCurrent: includes, meaning: includes ? x.meaning : msg('ohne kurzfristigen Teil') }
  }

  // The unit of the revenue is the currency; ASML, for one, reports us-gaap in euros.
  const newest = (cs: Cand[]): Cand | undefined => cs.reduce<Cand | undefined>((a, b) => (!a || b.sv.end > a.sv.end || (b.sv.end === a.sv.end && better(b, a)) ? b : a), undefined)
  const currency = (newest(cands('revenue')) ?? newest(cands('assets')))?.unit ?? 'USD'

  const assets = cands('assets', currency)
  const top = newest(assets)
  const yearEnds: string[] = []
  // Any annual report counts, even when a later 10-Q repeated the same balance sheet.
  const annualAssets = (raw.get('Assets') ?? []).filter((f) => f.unit === currency && ANNUAL_FORM.test(f.form))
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
  for (const concept of Object.keys(CONCEPTS) as Concept[]) {
    if (concept === 'shares') continue
    const cs = cands(concept, currency)
    if (!STOCKS.has(concept)) {
      const vals = yearEnds.flatMap((e) => { const x = near(cs, e); return x ? [withPrior(x)] : [] })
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
  const annualFiled = annualAssets.filter((f) => Math.abs(ms(f.end) - ms(newestEnd)) <= TAIL).reduce((m, f) => (f.filed > m ? f.filed : m), '')
  const cover = newest(cands('shares'))
  const diluted = annual.dilutedShares?.at(-1)
  if (cover && cover.sv.filed >= annualFiled) latest.shares = cover.sv
  else if (diluted && Math.abs(ms(diluted.end) - ms(newestEnd)) <= TAIL) {
    const { prior: _p, ...rest } = diluted
    latest.shares = { ...rest, mark: 'substitute', meaning: msg('gewichteter Durchschnitt statt Stand am Stichtag') }
  } else notReported.shares = [newestEnd]

  return { cik: c.cik, name: c.name, sic: c.sic, currency, asOf, lastReport, lastAnnual: { end: newestEnd, filed: annualFiled }, yearEnds, annual, balances, latest, notReported }
}
