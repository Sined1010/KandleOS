// What the rate sources (Treasury, ECB, rates.ts) share: their options, day arithmetic and the cache of parsed rows.
import type { Curve } from '../shared/analysis/rateCurrency.ts'
import { fromWall, wall } from '../shared/calendar.ts'
import type { SecCache } from './sec/client.ts'

/** `fredKey`: the PC's FRED key, '' when the PC has none; absent on the phone, which cannot hold one. */
export type RateOpts = { cache: SecCache; now(): number; version: string; fredKey?: string }

const DAY_MS = 86_400_000
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`)
export const shift = (d: string, days: number) => new Date(dayMs(d) + days * DAY_MS).toISOString().slice(0, 10)

/** `day` minus whole months, the day of month cut back to the shorter month's end (31 March − 1 month = 28/29 February). */
export function monthsBack(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 - n, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10)
}

const NY = 'America/New_York'
const NOON = 12 * 3600
/** The New York calendar day of a time in milliseconds. */
export const nyDay = (ms: number) => wall(ms / 1000, NY).date
/** The last 12:00 New York at or before `ms`, in milliseconds. */
export function lastNoon(ms: number): number {
  const w = wall(ms / 1000, NY)
  return fromWall(w.sec >= NOON ? w.date : shift(w.date, -1), NOON, NY) * 1000
}

export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
export const isDayText = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
/** The fields of a cached row, to check its shape; {} for anything that is no object. */
export const fieldsOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
export function isCurve(v: unknown): v is Curve {
  const r = fieldsOf(v)
  return isDayText(r.day) && [r.m3, r.y2, r.y10].every((x) => x === null || isNum(x))
}

/** One cached list of parsed rows: read back when `fresh` and of the expected shape, else loaded and saved; an empty answer is not cached; load errors throw. */
export async function cachedRows<T>(key: string, o: RateOpts, fresh: (savedAt: number) => boolean, isRow: (v: unknown) => v is T, load: () => Promise<T[]>): Promise<T[]> {
  const hit = await o.cache.read(key).catch(() => null)
  if (hit && fresh(hit.savedAt)) {
    try {
      const v: unknown = JSON.parse(hit.body)
      if (Array.isArray(v) && v.every(isRow)) return v
    } catch {
      // a damaged cache file: fetch again
    }
  }
  const out = await load()
  if (out.length) await o.cache.write(key, JSON.stringify(out)).catch(() => {})
  return out
}
