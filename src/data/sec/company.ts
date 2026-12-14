// Ticker -> CIK -> name, SIC and the XBRL company facts, from the SEC.
import { isGap, type Gap } from '../../shared/analysis/asof.ts'
import { secHome } from '../../shared/analysis/coverage.ts'
import { t } from '../../shared/i18n.ts'
import { conceptTags } from '../../shared/sec/concepts.ts'
import { COMPANY_MAX_AGE, secFetch, TICKERS_MAX_AGE, type SecOpts } from './client.ts'
import { cikForIsin } from './foreign.ts'

export type SecCompany = {
  cik: string
  name: string
  sic: number | null
  facts: unknown
  /** Annual report filings (10-K, 20-F, 40-F, also /A) from the submissions, newest first. */
  annualFilings?: { form: string; filed: string }[]
  /** Found through a US ISIN on a home venue: the line is a depositary receipt (an ADR's own ISIN), not the ordinary share. */
  receipt?: true
  /** The ISIN a home listing was mapped through. */
  isin?: string
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export async function secCompany(
  symbol: string,
  o: SecOpts,
  keep: (taxonomy: string, tag: string) => boolean = () => true,
  /** Names `keep` in the cache key, so a narrower cached answer is never read for a wider filter. */
  keepSig = ''
): Promise<SecCompany | Gap> {
  const what = t('Firmendaten')
  try {
    const tickers = await secFetch('tickers', 'https://www.sec.gov/files/company_tickers.json', TICKERS_MAX_AGE, o)
    // The SEC writes share classes with a dash (BRK-B).
    const want = symbol.trim().toUpperCase().replace(/\./g, '-')
    const row = isObj(tickers) ? Object.values(tickers).find((r) => isObj(r) && r.ticker === want) : undefined
    const num = isObj(row) ? Number(row.cik_str) : NaN
    if (!Number.isInteger(num) || num <= 0) return { what, reason: t('Keine SEC-Meldung für dieses Symbol') }
    return await secCompanyByCik(String(num).padStart(10, '0'), o, keep, keepSig)
  } catch {
    return { what, reason: t('Quelle hat nicht geantwortet') }
  }
}

const ANNUAL = /^(10-K|20-F|40-F)(\/A)?$/

/** Annual forms of `filings.recent` (parallel arrays), junk entries skipped, newest first. */
function annualFilings(sub: unknown): { form: string; filed: string }[] {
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

/** The part of secCompany from the CIK on (10 digits). */
export async function secCompanyByCik(
  cik: string,
  o: SecOpts,
  keep: (taxonomy: string, tag: string) => boolean = () => true,
  keepSig = ''
): Promise<SecCompany | Gap> {
  const what = t('Firmendaten')
  try {
    const sub = await secFetch(`sub-${cik}`, `https://data.sec.gov/submissions/CIK${cik}.json`, COMPANY_MAX_AGE, o)
    // 404: the SEC has no XBRL statements for this CIK, which is not a failure of the source.
    const facts = await secFetch(`facts-${cik}${keepSig && `-${keepSig}`}`, `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, COMPANY_MAX_AGE, o, (v) => {
      const all = isObj(v) && isObj(v.facts) ? v.facts : {}
      const kept: Record<string, Record<string, unknown>> = {}
      for (const [tx, tags] of Object.entries(all)) {
        if (!isObj(tags)) continue
        // An emptied taxonomy stays, so the cached answer still shows which taxonomies the firm has.
        const k: Record<string, unknown> = (kept[tx] = {})
        for (const [tag, val] of Object.entries(tags)) if (keep(tx, tag)) k[tag] = val
      }
      return { facts: kept }
    }).catch((e) => (e instanceof Error && /^SEC HTTP 404/.test(e.message) ? null : Promise.reject(e)))
    if (facts === null) return { what, reason: t('Keine Jahreszahlen bei der SEC') }
    const sic = isObj(sub) ? Number.parseInt(String(sub.sic), 10) : NaN
    return {
      cik,
      name: isObj(sub) && typeof sub.name === 'string' ? sub.name : cik,
      sic: Number.isFinite(sic) ? sic : null,
      facts: isObj(facts) ? facts.facts : {},
      annualFilings: annualFilings(sub)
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
/** A company with only the figures normalize reads, cached per tag list (PC and phone). */
export const conceptCompany = (symbol: string, o: SecOpts): Promise<SecCompany | Gap> => secCompany(symbol, o, keepConcepts, CONCEPT_SIG)

const ISINS_MAX_AGE = 30 * 86_400_000

/** The ISINs of a home listing, kept per symbol (each run would ask Wikidata again); a failed lookup throws and is not kept. */
async function keptIsins(symbol: string, o: SecOpts, isinOf: (symbol: string) => Promise<string | string[] | undefined>): Promise<string[]> {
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
 * Company for any symbol: a US ticker from the ticker list, a home listing (SAP.DE) via its ISINs (at most 3, the
 * first that maps to a CIK wins). `isinOf` may name several ISINs of one listing.
 */
export async function companyFor(symbol: string, o: SecOpts, isinOf: (symbol: string) => Promise<string | string[] | undefined>): Promise<SecCompany | Gap> {
  // A home listing never takes the US list: BA.PA is not the preferred share BA-PA.
  if (!secHome(symbol)) return conceptCompany(symbol, o)
  let isins: string[]
  try {
    isins = await keptIsins(symbol, o, isinOf)
  } catch {
    return { what: t('Firmendaten'), reason: t('Quelle hat nicht geantwortet') }
  }
  // One text for a home listing without a match, as cikForIsin gives it (no ISIN, only invalid ones, no name match).
  const none: Gap = { what: t('Firmendaten'), reason: t('Keine SEC-Meldung gefunden') }
  let last = none
  for (const isin of isins) {
    const cik = await cikForIsin(isin, o)
    if (!isGap(cik)) {
      const c = await secCompanyByCik(cik, o, keepConcepts, CONCEPT_SIG)
      return isGap(c) ? c : { ...c, isin, ...(isin.startsWith('US') && { receipt: true as const }) }
    }
    // A source that did not answer outranks a later "no match": that ISIN might have matched.
    if (cik.reason !== none.reason) last = cik
  }
  return last
}
