// A home-listed symbol (SAP.DE) has no entry in the SEC ticker list: ISIN -> Wikidata -> CIK, valid only when a name matches.
import type { Gap } from '../../shared/analysis/asof.ts'
import { t } from '../../shared/i18n.ts'
import { isinValid, wikidataTwice } from '../isin.ts'
import { isObj } from '../../shared/types.ts'
import { COMPANY_MAX_AGE, secFetch, type SecOpts } from './client.ts'

const LEGAL = new Set('se ag nv n v sa s a plc ltd limited inc incorporated corp corporation co company holding holdings group asa ab oyj spa kgaa as kk'.split(' '))
const MAPPING_MAX_AGE = 30 * 86_400_000
const MAX_CANDIDATES = 3

/** Lower case without accents and punctuation, legal forms dropped as whole words ("SAP SE" = "SAP"). */
export const simpleName = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[.,/&-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !LEGAL.has(w))
    .join(' ')

const gap = (reason: string): Gap => ({ what: t('Firmendaten'), reason })

const query = (isin: string): string =>
  `SELECT DISTINCT ?cik ?label ?alias ?official WHERE { ?item wdt:P946 ${JSON.stringify(isin)} . ?item wdt:P5531 ?cik .
    OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="en") }
    OPTIONAL { ?item skos:altLabel ?alias FILTER(LANG(?alias)="en") }
    OPTIONAL { ?item p:P1448 ?o . ?o ps:P1448 ?official . OPTIONAL { ?o pq:P407 ?l } FILTER(!BOUND(?l) || ?l = wd:Q1860) } }`

/** CIK (10 digits) -> English names Wikidata knows for the item; throws when Wikidata fails twice. */
async function wikidataCandidates(isin: string, o: SecOpts): Promise<Map<string, Set<string>>> {
  const url = 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(query(isin))
  // Wikidata refused the SEC's contact address, so it gets the project's own name (as in isin.ts).
  const init = { headers: { 'User-Agent': 'KandleOS (https://github.com/Sined1010/kandleos)', Accept: 'application/sparql-results+json' }, timeoutMs: 15_000 }
  const res = await wikidataTwice(url, init, o.sleep)
  if (!res.ok) throw new Error(`Wikidata HTTP ${res.status}`)
  const rows: unknown[] = (await res.json())?.results?.bindings ?? []
  const out = new Map<string, Set<string>>()
  for (const r of rows) {
    if (!isObj(r)) continue
    const num = Number(isObj(r.cik) ? r.cik.value : NaN)
    if (!Number.isInteger(num) || num <= 0) continue
    const cik = String(num).padStart(10, '0')
    const names = out.get(cik) ?? out.set(cik, new Set()).get(cik)!
    for (const k of ['label', 'alias', 'official']) {
      const v = r[k]
      const name = isObj(v) && typeof v.value === 'string' ? simpleName(v.value) : ''
      // A name that was only a legal form ("Holding AG") would match any other such name.
      if (name) names.add(name)
    }
  }
  return out
}

/**
 * The SEC CIK of a company by its ISIN, only when a Wikidata name equals the SEC name; the answer is kept 30 days.
 * Number and names come from the same item, which anyone can edit: two firms whose names both fit give no mapping.
 * shortcut: one wrong firm in place of the right one still fits itself, compare with a name from another source if seen.
 */
export async function cikForIsin(isin: string, o: SecOpts): Promise<string | Gap> {
  const key = `isin-${isin}`
  const none = gap(t('Keine SEC-Meldung gefunden'))
  // Foreign input: it names a cache file and goes into the query.
  if (!isinValid(isin)) return none
  const hit = await o.cache.read(key).catch(() => null)
  if (hit && o.now() - hit.savedAt < MAPPING_MAX_AGE) {
    try {
      const v = JSON.parse(hit.body)
      if (isObj(v)) return typeof v.cik === 'string' && /^\d{10}$/.test(v.cik) ? v.cik : none
    } catch {
      // a damaged cache file: ask again
    }
  }
  const names = await wikidataCandidates(isin, o).catch(() => null)
  if (!names) return gap(t('Wikidata hat nicht geantwortet'))
  try {
    const cands = [...names].sort(([a], [b]) => a.localeCompare(b)).slice(0, MAX_CANDIDATES)
    let found: string | null = null
    // A "no match" made only of SEC 404s may be passing, so it is not kept; no candidate at all or a real name is.
    let named = !cands.length
    for (const [cik, names] of cands) {
      // 404: a wrong CIK in Wikidata is no name, not a failure of the source; the next candidate is tried.
      const sub = await secFetch(`sub-${cik}`, `https://data.sec.gov/submissions/CIK${cik}.json`, COMPANY_MAX_AGE, o)
        .catch((e) => (e instanceof Error && /^SEC HTTP 404/.test(e.message) ? null : Promise.reject(e)))
      if (sub !== null) named = true
      // Whole-name equality; a prefix match would take subsidiaries.
      const secName = isObj(sub) && typeof sub.name === 'string' ? simpleName(sub.name) : ''
      if (!secName || !names.has(secName)) continue
      if (found) {
        found = null
        break
      }
      found = cik
    }
    if (found || named) await o.cache.write(key, JSON.stringify({ cik: found })).catch(() => {})
    return found ?? none
  } catch {
    return gap(t('Quelle hat nicht geantwortet'))
  }
}
