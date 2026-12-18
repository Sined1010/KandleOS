// SEC EDGAR fetch layer: identifying User-Agent, at most 10 requests per second, file cache with an age limit.
import { http } from '../http.ts'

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
  contact?: string
  /** Waits for the throttle; tests fake it together with `now`. */
  sleep?(ms: number): Promise<void>
}

export const secUserAgent = (version: string, contact = 'contact@example.com'): string => `KandleOS/${version} (${contact})`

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

/** Same as secJson, with the cache key chosen by the caller and `shape` applied before the answer is cached; `parse` reads the answer only, the cache always holds JSON. */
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
  const res = await http(url, { headers: { 'User-Agent': secUserAgent(o.version, o.contact) }, timeoutMs: 30_000 })
  if (!res.ok) throw new Error(`SEC HTTP ${res.status}`)
  const v = parse(await res.text())
  const out = shape ? shape(v) : v
  await o.cache.write(key, JSON.stringify(out)).catch(() => {})
  return out
}

export const secJson = (url: string, maxAgeMs: number, o: SecOpts): Promise<unknown> =>
  secFetch(url.toLowerCase().replace(/[^a-z0-9]+/g, '-'), url, maxAgeMs, o)
