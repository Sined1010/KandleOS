// The newest quarter against the same quarter a year earlier, both from the newest 10-Q or 10-K (its comparative column).
// Cumulative figures (cash flow, always the fourth quarter) become a quarter by subtracting the previous report's pair.
import { asOfDay, type Gap } from '../analysis/asof.ts'
import type { SecCompany } from '../../data/sec/company.ts'
import { msg, t } from '../i18n.ts'
import { CONCEPTS as TAGS, LENDER_REVENUE } from './concepts.ts'
import { readFacts, type Fundamentals, type Mark, type RawFact, type SecValue } from './normalize.ts'

export type QConcept = 'revenue' | 'grossProfit' | 'costOfRevenue' | 'operatingIncome' | 'netIncome' | 'epsDiluted' | 'cfo' | 'capex'
export type QValue = { value: number; prior: number; how: 'reported' | 'derived'; tag: string; mark: Mark; meaning?: string }
export type Quarter = {
  form: string; filed: string; accn: string
  end: string; priorEnd: string
  /** Length of the quarter and of the prior one in days; null when not known. */
  days: number | null; priorDays: number | null
  values: Partial<Record<QConcept, QValue>>
  /** Reason, without digits. */
  missing: Partial<Record<QConcept, string>>
}

const CONCEPTS: QConcept[] = ['revenue', 'grossProfit', 'costOfRevenue', 'operatingIncome', 'netIncome', 'epsDiluted', 'cfo', 'capex']
const DAY = 86400000
const span = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / DAY)
const len = (f: RawFact): number => span(f.start!, f.end) + 1
const near = (a: string, b: string): boolean => Math.abs(span(a, b)) <= 4
const isQuarter = (f: RawFact): boolean => len(f) >= 80 && len(f) <= 120
// A subtracted quarter spans one quarter only; a 53-week year's fourth quarter has seventeen weeks (Costco).
const oneQuarter = (from: string, to: string): boolean => span(from, to) >= 80 && span(from, to) <= 120
// One fiscal year back: 52 or 53 weeks, or a calendar year.
const yearBefore = (e: string, end: string): boolean => [357, 364, 365, 366, 371].some((n) => Math.abs(span(end, e) - n) <= 4)

/** Period facts of the year's tag from 10-Qs and 10-Ks; a composed tag (`A+B-C`) only where every part is in the same report and period. */
function factsOf(c: SecCompany, tag: string, unit: string, asOf: number): RawFact[] {
  const parts = [...tag.matchAll(/([+-]?)([^+-]+)/g)].map((m) => ({
    sign: m[1] === '-' ? -1 : 1,
    fs: readFacts(c, 'us-gaap', m[2], asOf).filter((f) => f.start && f.unit === unit && (f.form === '10-Q' || f.form === '10-K'))
  }))
  return parts[0].fs.flatMap((f0) => {
    let val = f0.val
    for (const p of parts.slice(1)) {
      const f = p.fs.find((o) => o.accn === f0.accn && o.start === f0.start && o.end === f0.end)
      if (!f) return []
      val += p.sign * f.val
    }
    return [{ ...f0, val }]
  })
}

export function quarterOf(c: SecCompany, f: Fundamentals, asOf: number): Quarter | Gap {
  const what = t('Quartals-Rückblick')
  const none = { what, reason: t('Keine Quartalszahlen bei der SEC') }
  if (f.taxonomy !== 'us-gaap') return none
  const missing: Quarter['missing'] = {}
  const series: [QConcept, SecValue, RawFact[]][] = []
  for (const k of CONCEPTS) {
    // The tag of the last year, so quarter and year mean the same.
    const last = f.annual[k]?.at(-1)
    if (last) series.push([k, last, factsOf(c, last.tag, k === 'epsDiluted' ? `${f.currency}/shares` : f.currency, asOf)])
    else missing[k] = msg('nicht gemeldet')
  }
  const all = series.flatMap(([, , fs]) => fs)
  const top = all.reduce<RawFact | undefined>((a, b) => (!a || b.filed > a.filed || (b.filed === a.filed && b.accn > a.accn) ? b : a), undefined)
  const E = all.filter((x) => x.accn === top?.accn && len(x) <= 380).reduce((m, x) => (x.end > m ? x.end : m), '')
  if (!top || !E) return none
  if (span(E, asOfDay(asOf, 'America/New_York')) > 200) return { what, reason: t('Quartalszahlen zu alt') }

  const values: Quarter['values'] = {}
  let lengths: [number, number, string] | undefined // days, prior days, prior end of the first concept read
  for (const [k, year, yearFacts] of series) {
    let last = year
    let fs = yearFacts
    // Revenue under another name in the 10-Q (JPM, Oracle): only a tag the year's own 10-K reports with exactly the same value.
    if (k === 'revenue' && !fs.some((x) => x.accn === top.accn && near(x.end, E))) {
      for (const { tag } of [...TAGS.revenue.tags.filter((d) => d.kind === 'exact'), ...LENDER_REVENUE.tags]) {
        if (tag === year.tag) continue
        const alt = factsOf(c, tag, f.currency, asOf)
        if (!alt.some((x) => x.accn === year.accn && x.end === year.end && x.val === year.value && x.start && len(x) > 350)) continue
        if (!alt.some((x) => x.accn === top.accn && near(x.end, E))) continue
        last = { ...year, tag, mark: 'substitute', meaning: msg('im Quartalsbericht unter anderem Namen gemeldet, Jahreswert gleich') }
        fs = alt
        break
      }
    }
    const here = fs.filter((x) => x.accn === top.accn)
    const put = (value: number, prior: number, how: QValue['how'], days: number, priorDays: number, priorEnd: string): void => {
      values[k] = { value, prior, how, tag: last.tag, mark: last.mark, ...(last.meaning ? { meaning: last.meaning } : {}) }
      lengths ??= [days, priorDays, priorEnd]
    }
    const cur = here.find((x) => near(x.end, E) && isQuarter(x))
    const pri = cur && here.find((x) => yearBefore(E, x.end) && isQuarter(x))
    if (cur && pri) { put(cur.val, pri.val, 'reported', len(cur), len(pri), pri.end); continue }
    if (!here.some((x) => near(x.end, E))) { missing[k] = msg('im Quartalsbericht anders gemeldet'); continue }
    // Earnings per share are never subtracted: the share count differs between the periods.
    if (k === 'epsDiluted') { missing[k] = cur ? msg('Vorjahresquartal nicht gemeldet') : msg('im Bericht nur für das Geschäftsjahr gemeldet'); continue }
    // A 10-Q may also hold twelve-month figures (Amazon), so those are never taken as cumulative.
    const max = top.form === '10-Q' ? 300 : 380
    const curY = here.filter((x) => near(x.end, E) && len(x) > 100 && len(x) <= max).sort((a, b) => len(b) - len(a))[0]
    const priY = curY && here.find((x) => yearBefore(E, x.end) && Math.abs(len(x) - len(curY)) <= 8)
    // The previous report's pair by its start dates, never by fixed lengths (PepsiCo's sixteen-week quarter); both from one
    // report, and never an older report when the one just before is missing (that would make a half year a quarter).
    const prev = curY && priY && fs
      .filter((x) => x.accn !== top.accn && near(x.start!, curY.start!) && oneQuarter(x.end, curY.end))
      .sort((a, b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed))
      .flatMap((pc) => {
        const pp = fs.find((x) => x.accn === pc.accn && near(x.start!, priY.start!) && Math.abs(len(x) - len(pc)) <= 8 && oneQuarter(x.end, priY.end))
        return pp ? [[pc, pp] as const] : []
      })[0]
    if (!curY || !priY || !prev) { missing[k] = msg('Vorbericht fehlt oder anderes Geschäftsjahr'); continue }
    // A restated prior year (discontinued operations) no longer matches the old report's cumulative pair.
    const old = fs.find((x) => x.accn !== top.accn && x.filed < top.filed && near(x.start!, priY.start!) && near(x.end, priY.end))
    if (old && Math.abs(old.val - priY.val) > (Math.abs(priY.val) < 1 ? 0.005 : Math.abs(priY.val) * 0.005)) { missing[k] = msg('Vorjahr im Bericht neu berechnet'); continue }
    const [pc, pp] = prev
    put(curY.val - pc.val, priY.val - pp.val, 'derived', span(pc.end, curY.end), span(pp.end, priY.end), priY.end)
  }
  if (!lengths) return none
  return { form: top.form, filed: top.filed, accn: top.accn, end: E, priorEnd: lengths[2], days: lengths[0], priorDays: lengths[1], values, missing }
}
