// Ticker -> CIK -> name, SIC and the XBRL company facts, from the SEC.
import { asOfDay, isGap, type Gap } from '../../shared/analysis/asof.ts'
import { secHome } from '../../shared/analysis/coverage.ts'
import { nameAt } from '../../shared/analysis/profile.ts'
import { t } from '../../shared/i18n.ts'
import { conceptTags } from '../../shared/sec/concepts.ts'
import { WikidataDown } from '../isin.ts'
import { isObj } from '../../shared/types.ts'
import { COMPANY_MAX_AGE, secFetch, TICKERS_MAX_AGE, type SecOpts } from './client.ts'
import { cikForIsin } from './foreign.ts'

/** Master data of the submissions answer; every field is left out when the SEC sent nothing usable. */
export type SecMaster = {
  industry?: string
  office?: string
  size?: 'large' | 'mid' | 'small'
  yearEndMonth?: number
  exchanges: string[]
  formerNames: { name: string; from: string; to: string }[]
}

export type SecCompany = {
  cik: string
  name: string
  sic: number | null
  facts: unknown
  /** Annual report filings (10-K, 20-F, 40-F, also /A) from the submissions, newest first. */
  annualFilings?: { form: string; filed: string }[]
  master?: SecMaster
  /** Found through a US ISIN on a home venue: the line is a depositary receipt (an ADR's own ISIN), not the ordinary share. */
  receipt?: true
  /** The ISIN a home listing was mapped through. */
  isin?: string
}


/** The CIK (10 digits) of a US ticker; throws when the source does not answer. */
async function cikOfTicker(symbol: string, o: SecOpts): Promise<string | Gap> {
  const tickers = await secFetch('tickers', 'https://www.sec.gov/files/company_tickers.json', TICKERS_MAX_AGE, o)
  // The SEC writes share classes with a dash (BRK-B).
  const want = symbol.trim().toUpperCase().replace(/\./g, '-')
  const row = isObj(tickers) ? Object.values(tickers).find((r) => isObj(r) && r.ticker === want) : undefined
  const num = isObj(row) ? Number(row.cik_str) : NaN
  if (!Number.isInteger(num) || num <= 0) return { what: t('Firmendaten'), reason: t('Keine SEC-Meldung für dieses Symbol') }
  return String(num).padStart(10, '0')
}

const ANNUAL = /^(10-K|20-F|40-F)(\/A)?$/

/** Annual forms of `filings.recent` (parallel arrays), junk entries skipped, newest first. */
export function annualFilings(sub: unknown): { form: string; filed: string }[] {
  const recent = isObj(sub) && isObj(sub.filings) ? sub.filings.recent : undefined
  if (!isObj(recent) || !Array.isArray(recent.form) || !Array.isArray(recent.filingDate)) return []
  const dates: unknown[] = recent.filingDate
  const out: { form: string; filed: string }[] = []
  recent.form.forEach((form, i) => {
    const filed = dates[i]
    if (typeof form === 'string' && ANNUAL.test(form) && typeof filed === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(filed)) out.push({ form, filed })
  })
  return out.sort((x, y) => (x.filed < y.filed ? 1 : x.filed > y.filed ? -1 : 0))
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const day = (v: unknown): string | undefined => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v.slice(0, 10))) ? v.slice(0, 10) : undefined)

/** Master data from the submissions; undefined when nothing in it is usable. */
function masterOf(sub: unknown): SecMaster | undefined {
  if (!isObj(sub)) return undefined
  const industry = text(sub.sicDescription)
  const office = text(typeof sub.ownerOrg === 'string' ? sub.ownerOrg.replace(/^\d+\s*/, '') : undefined)
  const cat = typeof sub.category === 'string' ? sub.category : ''
  const size = /^Large accelerated/i.test(cat) ? 'large' : /^Accelerated/i.test(cat) ? 'mid' : /^Non-accelerated/i.test(cat) ? 'small' : undefined
  const fy = typeof sub.fiscalYearEnd === 'string' ? /^(\d{2})(\d{2})$/.exec(sub.fiscalYearEnd) : null
  const yearEndMonth = fy && +fy[1] >= 1 && +fy[1] <= 12 && +fy[2] >= 1 && +fy[2] <= 31 ? +fy[1] : undefined
  const venues = Array.isArray(sub.exchanges) ? [...new Set(sub.exchanges.map(text).filter((x): x is string => !!x))] : []
  // The list covers all papers of the firm: OTC beside a real exchange belongs to another one.
  const exchanges = venues.some((x) => x !== 'OTC') ? venues.filter((x) => x !== 'OTC') : venues
  const formerNames: SecMaster['formerNames'] = []
  if (Array.isArray(sub.formerNames)) {
    for (const x of sub.formerNames) {
      const name = isObj(x) ? text(x.name) : undefined
      const from = isObj(x) ? day(x.from) : undefined
      const to = isObj(x) ? day(x.to) : undefined
      if (name && from && to) formerNames.push({ name, from, to })
    }
  }
  formerNames.sort((a, b) => (a.to < b.to ? 1 : a.to > b.to ? -1 : 0))
  if (!industry && !office && !size && !yearEndMonth && !exchanges.length && !formerNames.length) return undefined
  return { ...(industry && { industry }), ...(office && { office }), ...(size && { size }), ...(yearEndMonth && { yearEndMonth }), exchanges, formerNames }
}

/** The company of a CIK (10 digits), with only the figures normalize reads; the cache key names their tag list. */
async function secCompanyByCik(cik: string, o: SecOpts): Promise<SecCompany | Gap> {
  const what = t('Firmendaten')
  try {
    const sub = await secFetch(`sub-${cik}`, `https://data.sec.gov/submissions/CIK${cik}.json`, COMPANY_MAX_AGE, o)
    // 404: the SEC has no XBRL statements for this CIK, which is not a failure of the source.
    const facts = await secFetch(`facts-${cik}-${CONCEPT_SIG}`, `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, COMPANY_MAX_AGE, o, (v) => {
      const all = isObj(v) && isObj(v.facts) ? v.facts : {}
      const kept: Record<string, Record<string, unknown>> = {}
      for (const [tx, tags] of Object.entries(all)) {
        if (!isObj(tags)) continue
        // An emptied taxonomy stays, so the cached answer still shows which taxonomies the firm has.
        const k: Record<string, unknown> = (kept[tx] = {})
        for (const [tag, val] of Object.entries(tags)) if (keepConcepts(tx, tag)) k[tag] = val
      }
      return { facts: kept }
    }).catch((e) => (e instanceof Error && /^SEC HTTP 404/.test(e.message) ? null : Promise.reject(e)))
    if (facts === null) return { what, reason: t('Keine Jahreszahlen bei der SEC') }
    const sic = isObj(sub) ? Number.parseInt(String(sub.sic), 10) : NaN
    const master = masterOf(sub)
    return {
      cik,
      name: isObj(sub) && typeof sub.name === 'string' ? sub.name : cik,
      sic: Number.isFinite(sic) ? sic : null,
      facts: isObj(facts) ? facts.facts : {},
      annualFilings: annualFilings(sub),
      ...(master && { master })
    }
  } catch {
    return { what, reason: t('Quelle hat nicht geantwortet') }
  }
}

/** FNV-1a of the sorted tag list in base 36: short, stable, and plain JS so it runs on the phone. */
function signature(list: string[]): string {
  let h = 0x811c9dc5
  for (const ch of list.sort().join(',')) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193)
  return (h >>> 0).toString(36)
}
export const CONCEPT_SIG = signature([...conceptTags('us-gaap')].map((x) => `us-gaap:${x}`).concat([...conceptTags('ifrs-full')].map((x) => `ifrs-full:${x}`)))
/** What normalize reads: the concept tags of us-gaap and ifrs-full, and dei. */
const keepConcepts = (tx: string, tag: string): boolean => tx === 'dei' || ((tx === 'us-gaap' || tx === 'ifrs-full') && conceptTags(tx).has(tag))

const ISINS_MAX_AGE = 30 * 86_400_000
/** The ISIN of a home listing; may name several of one listing. */
export type IsinOf = (symbol: string) => Promise<string | string[] | undefined>

/** The ISINs of a home listing, kept per symbol (each run would ask Wikidata again); a failed lookup throws and is not kept. */
async function keptIsins(symbol: string, o: SecOpts, isinOf: IsinOf): Promise<string[]> {
  // The symbol passed secHome, so it is safe as a file name.
  const key = `isins-${symbol}`
  const hit = await o.cache.read(key).catch(() => null)
  if (hit && o.now() - hit.savedAt < ISINS_MAX_AGE) {
    try {
      const v: unknown = JSON.parse(hit.body)
      // A cache file is foreign input too; cikForIsin checks each ISIN again.
      if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string').slice(0, 3)
    } catch {
      // a damaged cache file: ask again
    }
  }
  const isins = [await isinOf(symbol)].flat().filter((x): x is string => typeof x === 'string').slice(0, 3)
  await o.cache.write(key, JSON.stringify(isins)).catch(() => {})
  return isins
}

/**
 * The CIK of any symbol, without the company figures: a US ticker from the ticker list, a home listing (SAP.DE) via
 * its ISINs (at most 3; those that map must agree, else a wrong ISIN in Wikidata would bring in another firm).
 */
export async function cikOf(symbol: string, o: SecOpts, isinOf: IsinOf): Promise<{ cik: string; isin?: string } | Gap> {
  let isins: string[]
  try {
    // A home listing never takes the US list: BA.PA is not the preferred share BA-PA.
    if (!secHome(symbol)) {
      const cik = await cikOfTicker(symbol, o)
      return isGap(cik) ? cik : { cik }
    }
    isins = await keptIsins(symbol, o, isinOf)
  } catch (e) {
    return { what: t('Firmendaten'), reason: e instanceof WikidataDown ? t('Wikidata hat nicht geantwortet') : t('Quelle hat nicht geantwortet') }
  }
  // One text for a home listing without a match, as cikForIsin gives it (no ISIN, only invalid ones, no name match).
  const none: Gap = { what: t('Firmendaten'), reason: t('Keine SEC-Meldung gefunden') }
  let last = none
  let found: { cik: string; isin: string } | null = null
  for (const isin of isins) {
    const cik = await cikForIsin(isin, o)
    // A source that did not answer outranks a later "no match": that ISIN might have matched.
    if (isGap(cik)) last = cik.reason !== none.reason ? cik : last
    else if (found && found.cik !== cik) return none
    else found ??= { cik, isin }
  }
  return found ?? last
}

/** The SEC's name of a firm found through an ISIN, for a note on the sheet: a wrong mapping shows only there. */
export function mappedFirm(isin: string | undefined, sub: unknown, asOf: number): { firm?: string } {
  const name = isin && isObj(sub) ? text(sub.name) : undefined
  const firm = name && nameAt(name, masterOf(sub) ?? { exchanges: [], formerNames: [] }, asOfDay(asOf, 'America/New_York'))
  return firm ? { firm } : {}
}

/** Company for any symbol (found as in cikOf) with only the figures normalize reads, cached per tag list (PC and phone). */
export async function companyFor(symbol: string, o: SecOpts, isinOf: IsinOf): Promise<SecCompany | Gap> {
  const found = await cikOf(symbol, o, isinOf)
  if (isGap(found)) return found
  const { cik, isin } = found
  const c = await secCompanyByCik(cik, o)
  return isGap(c) || !isin ? c : { ...c, isin, ...(isin.startsWith('US') && { receipt: true as const }) }
}
