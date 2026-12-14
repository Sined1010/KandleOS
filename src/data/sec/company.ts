// Ticker -> CIK -> name, SIC and the XBRL company facts, from the SEC.
import type { Gap } from '../../shared/analysis/asof.ts'
import { t } from '../../shared/i18n.ts'
import { CONCEPT_TAGS } from '../../shared/sec/concepts.ts'
import { COMPANY_MAX_AGE, secFetch, TICKERS_MAX_AGE, type SecOpts } from './client.ts'

export type SecCompany = { cik: string; name: string; sic: number | null; facts: unknown }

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
    const cik = String(num).padStart(10, '0')
    const sub = await secFetch(`sub-${cik}`, `https://data.sec.gov/submissions/CIK${cik}.json`, COMPANY_MAX_AGE, o)
    const facts = await secFetch(`facts-${cik}${keepSig && `-${keepSig}`}`, `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, COMPANY_MAX_AGE, o, (v) => {
      const all = isObj(v) && isObj(v.facts) ? v.facts : {}
      const kept: Record<string, Record<string, unknown>> = {}
      for (const [tx, tags] of Object.entries(all)) {
        if (!isObj(tags)) continue
        // An emptied taxonomy stays as a marker: normalize tells an IFRS filer by it.
        const k: Record<string, unknown> = (kept[tx] = {})
        for (const [tag, val] of Object.entries(tags)) if (keep(tx, tag)) k[tag] = val
      }
      return { facts: kept }
    })
    const sic = isObj(sub) ? Number.parseInt(String(sub.sic), 10) : NaN
    return {
      cik,
      name: isObj(sub) && typeof sub.name === 'string' ? sub.name : want,
      sic: Number.isFinite(sic) ? sic : null,
      facts: isObj(facts) ? facts.facts : {}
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
export const CONCEPT_SIG = signature([...CONCEPT_TAGS])
/** What normalize reads: the us-gaap concept tags and dei. */
const keepConcepts = (tx: string, tag: string): boolean => tx === 'dei' || (tx === 'us-gaap' && CONCEPT_TAGS.has(tag))
/** A company with only the figures normalize reads, cached per tag list (PC and phone). */
export const conceptCompany = (symbol: string, o: SecOpts): Promise<SecCompany | Gap> => secCompany(symbol, o, keepConcepts, CONCEPT_SIG)
