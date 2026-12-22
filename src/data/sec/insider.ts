// The insider filings (Form 4) of one company at the SEC: find those of the days before a cut-off, load and sum them.
import { asOfDay, isGap, type Gap } from '../../shared/analysis/asof.ts'
import { INSIDER_DAYS, noInsiderFilings } from '../../shared/analysis/methods.ts'
import { fromWall, wall } from '../../shared/calendar.ts'
import { t } from '../../shared/i18n.ts'
import { isDay, parseForm4, sumForm4, type Form4, type SecInsider } from '../../shared/sec/form4.ts'
import { knownAt } from '../../shared/sec/normalize.ts'
import { COMPANY_MAX_AGE, secFetch, type SecOpts } from './client.ts'
import { annualFilings, cikOf, type IsinOf } from './company.ts'

export const FORM4_MAX = 150
const LISTS_MAX = 3
const AT_ONCE = 8
/** How long the whole search may take. */
const MAX_MS = 60_000
/** How many older filings show whether the firm reports insiders at all. */
const OLDER_MAX = 5

/** One entry of the firm's list; number and document are checked when it is loaded. */
type Entry = { filed: string; accn: unknown; doc: unknown }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const dayBefore = (asOf: number, days: number): string => asOfDay(asOf - days * 86_400, 'America/New_York')
// Yesterday's filings count from today on (knownAt), so a list saved before New York's midnight may lack them.
export const sinceMidnight = (o: SecOpts): number => Math.min(COMPANY_MAX_AGE, o.now() - fromWall(wall(o.now() / 1000, 'America/New_York').date, 0, 'America/New_York') * 1000)

/** The insider filings of one list (parallel arrays); throws when the list or a filing's day is unusable. */
function entries(list: unknown): Entry[] {
  const { form, filingDate, accessionNumber, primaryDocument } = isObj(list) ? list : {}
  if (!Array.isArray(form) || !Array.isArray(filingDate) || !Array.isArray(accessionNumber) || !Array.isArray(primaryDocument)) throw new Error('SEC list')
  return form.flatMap((f: unknown, i) => {
    if (f !== '4' && f !== '4/A') return []
    const filed: unknown = filingDate[i]
    if (!isDay(filed)) throw new Error('SEC list')
    return [{ filed, accn: accessionNumber[i], doc: primaryDocument[i] }]
  })
}

/** Names of the older lists whose days touch the window; throws when an entry cannot be read. */
function olderLists(files: unknown, from: string, asOf: number): string[] {
  if (files === undefined || files === null) return []
  if (!Array.isArray(files)) throw new Error('SEC list')
  return files.flatMap((f: unknown) => {
    if (!isObj(f) || !isDay(f.filingFrom) || !isDay(f.filingTo)) throw new Error('SEC list')
    if (f.filingTo <= from || !knownAt(f.filingFrom, asOf)) return []
    if (typeof f.name !== 'string' || !/^CIK\d{10}-submissions-\d{3}\.json$/.test(f.name)) throw new Error('SEC list')
    return [f.name.replace(/\.json$/, '')]
  })
}

/** The same filing may stand in the main list and an older one. */
const unique = (l: Entry[]): Entry[] => [...new Map(l.map((e) => [e.accn, e])).values()]

const positive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0
const isRow = (r: unknown): boolean =>
  isObj(r) && (r.side === 'buy' || r.side === 'sell') && (r.day === null || isDay(r.day)) && positive(r.shares) && (r.price === null || positive(r.price)) && typeof r.program === 'boolean'
/** A cached filing is foreign input too: the file may be damaged or edited. */
const isFiling = (v: unknown, filed: string): v is Form4 | 'other' =>
  v === 'other' ||
  (isObj(v) && v.filed === filed && typeof v.owner === 'string' && /^\d+$/.test(v.owner) && typeof v.holder === 'boolean' &&
    (v.plan === null || typeof v.plan === 'boolean') && (v.amends === undefined || isDay(v.amends)) && Array.isArray(v.rows) && v.rows.every(isRow))

async function loadOne(e: Entry, cik: string, o: SecOpts): Promise<Form4 | 'other'> {
  // The list names the styled page (xslF345X06/form4.xml); the filing itself lies beside that folder.
  const doc = typeof e.doc === 'string' ? e.doc.replace(/^xsl[^/]*\//, '') : ''
  if (typeof e.accn !== 'string' || !/^\d{10}-\d{2}-\d{6}$/.test(e.accn) || !/^[\w.-]+\.xml$/.test(doc)) throw new Error('SEC list')
  const nr = e.accn.replace(/-/g, '')
  const get = (maxAge: number): Promise<unknown> =>
    // The firm is part of the key: one filing stands in the lists of two firms and is 'other' for only one of them. Cached filings never expire, so a change of parseForm4's rules needs a new key prefix (a new field that isRow asks for does not: older ones are loaded again).
    secFetch(`f4-${cik}-${nr}`, `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${nr}/${doc}`, maxAge, o, (xml) => {
      const f = parseForm4(xml as string, cik, e.filed)
      if (f === null) throw new Error('SEC filing')
      return f
    }, (text) => text)
  const kept = await get(Infinity)
  if (isFiling(kept, e.filed)) return kept
  // -Infinity: no cached answer is young enough.
  return (await get(-Infinity)) as Form4 | 'other'
}

/** All or nothing: throws after the first group with a failed filing or when `until` has passed; what is loaded stays cached. */
async function load(list: Entry[], cik: string, o: SecOpts, until: number): Promise<(Form4 | 'other')[]> {
  const out: (Form4 | 'other')[] = []
  for (let i = 0; i < list.length; i += AT_ONCE) {
    if (o.now() >= until) throw new Error('SEC too slow')
    for (const r of await Promise.allSettled(list.slice(i, i + AT_ONCE).map((e) => loadOne(e, cik, o)))) {
      if (r.status === 'rejected') throw r.reason
      out.push(r.value)
    }
  }
  return out
}

/** Who bought and sold in the INSIDER_DAYS before the cut-off (Unix seconds), by filing day; never a partial sum. */
export async function secInsider(symbol: string, asOf: number, o: SecOpts, isinOf: IsinOf): Promise<SecInsider | Gap> {
  const gap = (reason: string): Gap => ({ what: t('Insider'), reason })
  const tooMany = gap(t('Zu viele Insider-Meldungen für eine vollständige Auswertung'))
  const until = o.now() + MAX_MS
  try {
    const firm = await cikOf(symbol, o, isinOf)
    if (isGap(firm)) return gap(firm.reason)
    const { cik } = firm
    // Same key and address as secCompanyByCik, so a run loads the list once.
    const sub = await secFetch(`sub-${cik}`, `https://data.sec.gov/submissions/CIK${cik}.json`, sinceMidnight(o), o)
    const { recent, files } = isObj(sub) && isObj(sub.filings) ? sub.filings : {}
    const from = dayBefore(asOf, INSIDER_DAYS)
    const all = entries(recent)
    if (!(recent as { filingDate: unknown[] }).filingDate.some((d) => isDay(d) && d <= from)) {
      const names = olderLists(files, from, asOf)
      if (names.length > LISTS_MAX) return tooMany
      for (const name of names) all.push(...entries(await secFetch(`subpage-${name}`, `https://data.sec.gov/submissions/${name}.json`, sinceMidnight(o), o)))
    }
    const known = all.filter((e) => knownAt(e.filed, asOf))
    const recentOnes = unique(known.filter((e) => e.filed > from))
    if (recentOnes.length > FORM4_MAX) return tooMany
    const own = (await load(recentOnes, cik, o, until)).filter((f) => f !== 'other')
    if (!own.length) {
      // Nobody traded, or the firm does not report insiders to the SEC at all: only its older filings tell.
      const yearAgo = dayBefore(asOf, 365)
      const older = unique(known.filter((e) => e.filed <= from && e.filed > yearAgo)).sort((a, b) => b.filed.localeCompare(a.filed))
      if ((await load(older.slice(0, OLDER_MAX), cik, o, until)).every((f) => f === 'other')) return gap(noInsiderFilings())
    }
    const annual = annualFilings(sub).find((r) => knownAt(r.filed, asOf))
    const usd = !!annual?.form.startsWith('10-K')
    // A correction of a filing from before the window is about a deal from before it.
    const sum = sumForm4(own.filter((f) => !f.amends || f.amends > from), usd)
    // A trade reported late may be older than the window; a later one could then stand in a filing not loaded here.
    const inWindow = (day: string | null): string | null => (day && day > from ? day : null)
    return { ...sum, lastBuy: inWindow(sum.lastBuy), lastSell: inWindow(sum.lastSell), foreign: !!annual && !usd }
  } catch {
    return gap(t('Quelle hat nicht geantwortet'))
  }
}
