// The risk sections of a company's annual reports and the MD&A reasons of its quarter's report at the SEC: find, load, keep only the extracts.
import { isGap, type Gap } from '../../shared/analysis/asof.ts'
import { t } from '../../shared/i18n.ts'
import { mdaReasons, plausibleRisks, riskList, type Risk } from '../../shared/sec/filingText.ts'
import { isDay } from '../../shared/sec/form4.ts'
import { knownAt } from '../../shared/sec/normalize.ts'
import { isObj } from '../../shared/types.ts'
import { secFetch, type SecOpts } from './client.ts'
import { cikOf, mappedFirm, type IsinOf } from './company.ts'
import { sinceMidnight } from './insider.ts'

/** A filing never changes; its extract is kept a year. */
export const FILING_MAX_AGE = 365 * 86_400_000
const HEAD_MAX = 700
const BODY_MAX = 30_000
const SENTENCE_MAX = 600
const DAY_MS = 86_400_000

export type FiledRisks = { form: string; filed: string; accn: string; items: Risk[] }
/** old is a gap when only the prior year is missing or unusable. */
export type SecRisks = { now: FiledRisks; old: FiledRisks | Gap; /** The SEC's name of the firm when an ISIN led to it. */ firm?: string }

type Entry = { form: string; filed: string; accn: unknown; doc: unknown }
/** ok: the full list passed plausibleRisks, which the cut items cannot show again. */
type Extract = { ok: boolean; items: Risk[] }

const ANNUAL = /^(10-K|20-F|40-F)$/
const daysBefore = (day: string, n: number): string => new Date(Date.parse(day) - n * DAY_MS).toISOString().slice(0, 10)

/** Filings of the given forms in one list (parallel arrays), newest first; throws when the list or such a filing's day is unusable. */
function entries(list: unknown, forms: RegExp): Entry[] {
  const { form, filingDate, accessionNumber, primaryDocument } = isObj(list) ? list : {}
  if (!Array.isArray(form) || !Array.isArray(filingDate) || !Array.isArray(accessionNumber) || !Array.isArray(primaryDocument)) throw new Error('SEC list')
  return form.flatMap((f: unknown, i) => {
    if (typeof f !== 'string' || !forms.test(f)) return []
    const filed: unknown = filingDate[i]
    if (!isDay(filed)) throw new Error('SEC list')
    return [{ form: f, filed, accn: accessionNumber[i], doc: primaryDocument[i] }]
  }).sort((a, b) => b.filed.localeCompare(a.filed))
}

/** Number and address of a filing's main document; throws when either is unusable. */
function docOf(e: Entry, cik: string): { accn: string; url: string } {
  if (typeof e.accn !== 'string' || !/^\d{10}-\d{2}-\d{6}$/.test(e.accn) || typeof e.doc !== 'string' || !/^[\w.-]+\.htm$/.test(e.doc)) throw new Error('SEC list')
  return { accn: e.accn, url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${e.accn.replace(/-/g, '')}/${e.doc}` }
}

const isExtract = (v: unknown): v is Extract =>
  isObj(v) && typeof v.ok === 'boolean' && Array.isArray(v.items) &&
  v.items.every((r) => isObj(r) && typeof r.head === 'string' && r.head.length <= HEAD_MAX && typeof r.body === 'string' && r.body.length <= BODY_MAX)
const isReasons = (v: unknown): v is string[] | null => v === null || (Array.isArray(v) && v.every((s) => typeof s === 'string' && s.length <= SENTENCE_MAX))

/** A cached extract is foreign input too: a damaged or edited one is loaded again. Unusable (ok: false, null) extracts are kept a year as well, so a change of riskList's or mdaReasons' rules needs a new key prefix. */
async function extract<T>(key: string, url: string, o: SecOpts, valid: (v: unknown) => v is T, parse: (html: string) => unknown, shape?: (v: unknown) => unknown): Promise<T> {
  const kept = await secFetch(key, url, FILING_MAX_AGE, o, shape, parse)
  if (valid(kept)) return kept
  // -Infinity: no cached answer is young enough.
  const v = await secFetch(key, url, -Infinity, o, shape, parse)
  if (!valid(v)) throw new Error('SEC filing')
  return v
}

/** The risk list of one annual report; null when its headings cannot be read safely. */
async function risksOf(e: Entry, cik: string, o: SecOpts): Promise<FiledRisks | null> {
  const { accn, url } = docOf(e, cik)
  const r = await extract(`risks2-${accn}`, url, o, isExtract, (html) => {
    const l = riskList(html, e.form)
    const ok = plausibleRisks(l)
    // An unusable list is never read again, so its items would only fill the cache.
    return { ok, items: ok && l ? l.items : [] }
  }, (v) => {
    const x = v as Extract
    return { ok: x.ok, items: x.items.map((i) => ({ head: i.head.slice(0, HEAD_MAX), body: i.body.slice(0, BODY_MAX) })) }
  })
  return r.ok ? { form: e.form, filed: e.filed, accn, items: r.items } : null
}

/** The annual report filed 300 to 430 days before the newest, from the main list or one older list; null when there is none. */
async function prior(newest: Entry, recent: unknown, files: unknown, asOf: number, o: SecOpts): Promise<Entry | null> {
  const from = daysBefore(newest.filed, 430)
  const to = daysBefore(newest.filed, 300)
  const inWindow = (l: Entry[]) => l.find((e) => e.filed >= from && e.filed <= to && knownAt(e.filed, asOf)) ?? null
  const found = inWindow(entries(recent, ANNUAL))
  if (found || (recent as { filingDate: unknown[] }).filingDate.some((d) => isDay(d) && d <= from)) return found
  if (files === undefined || files === null) return null
  if (!Array.isArray(files)) throw new Error('SEC list')
  const lists = files.filter((f: unknown) => {
    if (!isObj(f) || !isDay(f.filingFrom) || !isDay(f.filingTo)) throw new Error('SEC list')
    return f.filingTo >= from && f.filingFrom <= to
  })
  // One list only: the one holding the day a year before, else the first that touches the window.
  const mid = daysBefore(newest.filed, 365)
  const pick: unknown = lists.find((f) => f.filingFrom <= mid && f.filingTo >= mid) ?? lists[0]
  if (pick === undefined) return null
  const name = isObj(pick) ? pick.name : undefined
  if (typeof name !== 'string' || !/^CIK\d{10}-submissions-\d{3}\.json$/.test(name)) throw new Error('SEC list')
  const page = name.replace(/\.json$/, '')
  // Same key and age as the insider search, so a run loads the list once.
  return inWindow(entries(await secFetch(`subpage-${page}`, `https://data.sec.gov/submissions/${page}.json`, sinceMidnight(o), o), ANNUAL))
}

async function submissions(cik: string, o: SecOpts): Promise<{ sub: unknown; recent: unknown; files: unknown }> {
  const sub = await secFetch(`sub-${cik}`, `https://data.sec.gov/submissions/CIK${cik}.json`, sinceMidnight(o), o)
  const { recent, files } = isObj(sub) && isObj(sub.filings) ? sub.filings : {}
  return { sub, recent, files }
}

/** The risk list of the newest annual report known at the cut-off (Unix seconds) and of the year before; never a half comparison. */
export async function secRisks(symbol: string, asOf: number, o: SecOpts, isinOf: IsinOf): Promise<SecRisks | Gap> {
  const what = t('Risiken im Jahresbericht')
  const gap = (reason: string): Gap => ({ what, reason })
  try {
    const firm = await cikOf(symbol, o, isinOf)
    if (isGap(firm)) return gap(firm.reason)
    const { sub, recent, files } = await submissions(firm.cik, o)
    // shortcut: the newest report is looked for in the main list only; a replay years back of a firm that files a lot gets this gap.
    const newest = entries(recent, ANNUAL).find((e) => knownAt(e.filed, asOf))
    if (!newest) return gap(t('Kein Jahresbericht bei der SEC'))
    const now = await risksOf(newest, firm.cik, o)
    if (!now) return gap(t('Überschriften im Bericht nicht sicher erkennbar'))
    const old = await prior(newest, recent, files, asOf, o).then((e) => e && risksOf(e, firm.cik, o)).catch(() => null)
    return { now, old: old ?? gap(t('Vergleich mit dem Vorjahr nicht möglich')), ...mappedFirm(firm.isin, sub, asOf) }
  } catch {
    return gap(t('Quelle hat nicht geantwortet'))
  }
}

/** The MD&A reason sentences of the report with exactly this number (10-Q or 10-K), quarter sentences first. */
export async function secReasons(symbol: string, accn: string, asOf: number, o: SecOpts, isinOf: IsinOf): Promise<string[] | Gap> {
  const gap = (reason: string): Gap => ({ what: t('Begründungen aus dem Lagebericht'), reason })
  const none = gap(t('im Bericht nicht gefunden'))
  try {
    const firm = await cikOf(symbol, o, isinOf)
    if (isGap(firm)) return gap(firm.reason)
    const { recent } = await submissions(firm.cik, o)
    // shortcut: the report is looked for in the main list only; a replay years back of a firm that files a lot gets this gap.
    const e = entries(recent, /^10-[QK]$/).find((x) => x.accn === accn && knownAt(x.filed, asOf))
    if (!e) return none
    const doc = docOf(e, firm.cik)
    const r = await extract(`mda2-${doc.accn}`, doc.url, o, isReasons, mdaReasons)
    return r && r.length >= 3 ? r : none
  } catch {
    return gap(t('Quelle hat nicht geantwortet'))
  }
}
