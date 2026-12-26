// SEC EDGAR fetch layer: identifying User-Agent, at most 10 requests per second, file cache with an age limit.
import { t } from '../../shared/i18n.ts'
import { http, tooBig } from '../http.ts'

export const TICKERS_MAX_AGE = 7 * 86_400_000
export const COMPANY_MAX_AGE = 86_400_000
export const SEC_PER_SECOND = 10

export interface SecCache {
  read(key: string): Promise<{ savedAt: number; body: string } | null>
  write(key: string, body: string): Promise<void>
}
export interface SecOpts {
  cache: SecCache
  now(): number
  version: string
  /** Waits for the throttle; tests fake it together with `now`. */
  sleep?(ms: number): Promise<void>
}

/** With the project's contact address: the SEC asks for one, and www.sec.gov refuses (403) a phone without it. */
export const secUserAgent = (version: string): string => `KandleOS/${version} kandleos@proton.me`

/** Why a SEC question got no data, for a gap in the report: refused, or no usable answer. */
export function secReason(e: unknown): string {
  const status = e instanceof Error && /^SEC HTTP (403|429)$/.exec(e.message)?.[1]
  return status ? refused(status) : t('Quelle hat nicht geantwortet')
}
const refused = (status: string): string => t('Die SEC hat die Anfrage abgelehnt (Fehler {status})', { status })
/** Whether that reason says the source itself is out, so asking for the next firm is pointless. */
export const secDown = (reason: string): boolean => [t('Quelle hat nicht geantwortet'), refused('403'), refused('429')].includes(reason)

// The limit is the SEC's per client, so the stamps are shared by all callers; one chain keeps the checks in order.
const stamps: number[] = []
let gate: Promise<unknown> = Promise.resolve()

function throttle(o: SecOpts): Promise<void> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const run = gate.then(async () => {
    for (;;) {
      while (stamps.length && o.now() - stamps[0] >= 1000) stamps.shift()
      if (stamps.length < SEC_PER_SECOND) break
      await sleep(stamps[0] + 1000 - o.now())
    }
    stamps.push(o.now())
  })
  gate = run.catch(() => {})
  return run
}

/** The largest known are a company's figures (JPMorgan and Alphabet: 8 to 10 MB). */
const MAX_BYTES = 40 * 1024 * 1024

/** A SEC answer, from the cache under `key` while it is young enough. `shape` is applied before it is cached; `parse` reads the answer only, the cache always holds JSON. */
export async function secFetch(
  key: string,
  url: string,
  maxAgeMs: number,
  o: SecOpts,
  shape?: (v: unknown) => unknown,
  parse: (text: string) => unknown = JSON.parse
): Promise<unknown> {
  const hit = await o.cache.read(key).catch(() => null)
  if (hit && o.now() - hit.savedAt < maxAgeMs) {
    try {
      return JSON.parse(hit.body)
    } catch {
      // a damaged cache file: fetch again
    }
  }
  await throttle(o)
  const res = await http(url, { headers: { 'User-Agent': secUserAgent(o.version) }, timeoutMs: 30_000, maxBytes: MAX_BYTES })
  if (!res.ok) throw new Error(`SEC HTTP ${res.status}`)
  const text = await res.text()
  // The phone's transport does not count: at least nothing that long is taken apart, which would block the app.
  if (text.length > MAX_BYTES) throw tooBig()
  const v = parse(text)
  const out = shape ? shape(v) : v
  await o.cache.write(key, JSON.stringify(out)).catch(() => {})
  return out
}
