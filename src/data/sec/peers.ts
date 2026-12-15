// Candidates for "similar companies": US filers of the same 3-digit industry with revenue and a share ticker.
import { type Gap } from '../../shared/analysis/asof.ts'
import { t } from '../../shared/i18n.ts'
import { SYMBOL_RE } from '../../shared/types.ts'
import { secFetch, TICKERS_MAX_AGE, type SecOpts } from './client.ts'
import { INDUSTRIES } from './industries.ts'

/** `revenue` in USD; `end`: last day of the year the frames row covers. */
export type Candidate = { cik: string; symbol: string; sic: number; revenue: number; end: string }

const DAY = 86_400_000
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const pad = (cik: number): string => String(cik).padStart(10, '0')
const TAGS = ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax']
// Preferred, warrant, unit and right lines of a firm (ANG-PD, X-WT); BRK-B and BF-B are real share classes.
const NOT_COMMON = /-(P[A-Z]?|W|WS|WT|U|UN|R|RI)$/
const MAX_ASKED = 30

/** The shipped table ('3571:1,2;7372:3') as CIK -> SIC. */
export function tableOf(text: string): Map<number, number> {
  const m = new Map<number, number>()
  for (const part of text.split(';')) {
    const [sic, ciks] = part.split(':')
    for (const c of (ciks ?? '').split(',')) if (c) m.set(Number(c), Number(sic))
  }
  return m
}
const SHIPPED = tableOf(INDUSTRIES.text)

/** Per CIK the larger revenue of both tags in a calendar year (zero, negative and non-numbers dropped). */
export async function revenues(year: number, o: SecOpts): Promise<Map<number, { val: number; end: string }>> {
  const out = new Map<number, { val: number; end: string }>()
  for (const tag of TAGS) {
    const rows = await secFetch(`frames-${tag}-${year}`, `https://data.sec.gov/api/xbrl/frames/us-gaap/${tag}/USD/CY${year}.json`, DAY, o, (v) => {
      // Throws before the cache: an empty list would stay for a day.
      if (!isObj(v) || !Array.isArray(v.data)) throw new Error('SEC frames without data')
      return v.data.flatMap((r) => (isObj(r) && Number.isInteger(r.cik) && typeof r.val === 'number' && r.val > 0 && typeof r.end === 'string' ? [[r.cik, r.val, r.end]] : []))
    })
    for (const r of Array.isArray(rows) ? rows : []) {
      const [cik, val, end] = r as [number, number, string]
      if (val > (out.get(cik)?.val ?? 0)) out.set(cik, { val, end })
    }
  }
  return out
}

/** CIK -> first listed ticker; firms whose first line is not a common share are left out. */
export async function tickersOf(o: SecOpts): Promise<Map<number, string>> {
  const list = await secFetch('tickers', 'https://www.sec.gov/files/company_tickers.json', TICKERS_MAX_AGE, o)
  const out = new Map<number, string>()
  for (const r of isObj(list) ? Object.values(list) : []) {
    if (!isObj(r) || !Number.isInteger(r.cik_str) || typeof r.ticker !== 'string') continue
    const cik = r.cik_str as number
    if (!out.has(cik)) out.set(cik, r.ticker.toUpperCase())
  }
  for (const [cik, s] of out) if (NOT_COMMON.test(s) || !SYMBOL_RE.test(s)) out.delete(cik)
  return out
}

/** The industry code of one firm from its submissions, kept 90 days; null when the SEC names none. A failed request throws. */
export async function sicOf(cik: string, o: SecOpts): Promise<number | null> {
  const v = await secFetch(`sic-${cik}`, `https://data.sec.gov/submissions/CIK${cik}.json`, 90 * DAY, o, (s) => ({ sic: isObj(s) ? Number.parseInt(String(s.sic), 10) || null : null }))
  return isObj(v) && typeof v.sic === 'number' ? v.sic : null
}

/** Every US filer of the same 3-digit industry with revenue in that calendar year and a share ticker. */
export async function candidatePool(sic: number, year: number, revenue: number, o: SecOpts, table: Map<number, number> = SHIPPED): Promise<Candidate[] | Gap> {
  const noAnswer: Gap = { what: t('Ähnliche Firmen'), reason: t('Quelle hat nicht geantwortet') }
  let revs: Map<number, { val: number; end: string }>
  let tickers: Map<number, string>
  try {
    revs = await revenues(year, o)
    tickers = await tickersOf(o)
  } catch {
    return noAnswer
  }
  // An answer without one firm is a broken one: an empty pool would read as "no similar companies".
  if (!revs.size) return noAnswer
  const industry = Math.floor(sic / 10)
  const out: Candidate[] = []
  const unknown: { cik: number; symbol: string; val: number; end: string }[] = []
  for (const [cik, r] of revs) {
    const symbol = tickers.get(cik)
    if (!symbol) continue
    const s = table.get(cik)
    if (s === undefined) unknown.push({ cik, symbol, ...r })
    else if (Math.floor(s / 10) === industry) out.push({ cik: pad(cik), symbol, sic: s, revenue: r.val, end: r.end })
  }
  // Firms the table lacks are asked only when their size fits, the closest first.
  const near = unknown
    .filter((u) => u.val >= revenue * 0.1 && u.val <= revenue * 10)
    .sort((a, b) => Math.abs(Math.log(a.val / revenue)) - Math.abs(Math.log(b.val / revenue)))
    .slice(0, MAX_ASKED)
  await Promise.all(
    near.map(async (u) => {
      const s = await sicOf(pad(u.cik), o).catch(() => null)
      if (s !== null && Math.floor(s / 10) === industry) out.push({ cik: pad(u.cik), symbol: u.symbol, sic: s, revenue: u.val, end: u.end })
    })
  )
  return out
}
