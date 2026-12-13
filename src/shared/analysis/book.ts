// Decision book: every rating an analysis gives is kept and later settled against the real closes and the index
// after 5 and 20 trading days, so KandleOS can say which basis led to good calls. Pure functions; main stores.
import { PROVIDERS, RATINGS, type ProviderId, type Rating } from '../agents.ts'
import { finite, slotOf, validZone } from '../archive.ts'
import { SYMBOL_RE } from '../types.ts'
import type { Daily } from './asof.ts'
import type { MethodId } from './coverage.ts'
import type { Horizon } from './rating.ts'

export type BookKind = 'live' | 'replay' | 'test'

export interface BookEntry {
  id: string
  book: BookKind
  symbol: string
  asOf: number
  /** Milliseconds. */
  decidedAt: number
  /** Time of the last finished bar on the cut-off day. */
  baseTime: number
  timeZone: string
  rating: Rating
  draft: Rating | null
  horizon: Horizon | null
  /** At most 440 characters: 400 of text plus the marks of the number check. */
  reason: string
  provider: ProviderId
  model: string
  source: string
  bench: string | null
  benchSource: string | null
  /** `parts` are the coverage parts that had data. */
  basis: { methods: MethodId[]; parts: string[]; version: 1 | 2 }
  appVersion: string
}

/** All returns in percent. */
export interface BookSettlement {
  id: string
  h: 5 | 20
  entryTime: number
  entry: number
  exitTime: number
  exit: number
  ret: number
  benchRet: number | null
  excess: number | null
}

export interface BookRow {
  basis: string
  rating: Rating
  n5: number
  excess5: number
  n20: number
  excess20: number
  abs20: number
  /** 20-day settlements without index, the ones `abs20` averages. */
  nAbs20: number
}

/** What `read()` of the book file gives, so `shared` needs no type from `main`. */
export interface BookData {
  entries: BookEntry[]
  settled: BookSettlement[]
  dropped: { id: string; h: 5 | 20; manual?: true }[]
  /** `writtenAt` in milliseconds, as `decidedAt`. */
  lessons: Record<string, { text: string; model: string; writtenAt: number }>
}

/** What the window gets of a book: the table plus the raw lines it lists. */
/** `noSource`: open entries whose price source the PC does not use for the value now. */
export type BookView = BookData & { rows: BookRow[]; noSource?: string[] }

/** Version 2: the rating means the direction of the price itself (version 1 was relative to the market). */
export const BOOK_VERSION = 2

/** After the expected end: an entry still open then is given up. */
export const BOOK_GIVE_UP = 60 * 86400

const BOOKS: BookKind[] = ['live', 'replay', 'test']
const METHODS: MethodId[] = ['technical', 'risk', 'compare', 'scenarios', 'rating', 'thesis']
const HORIZONS: Horizon[] = ['SHORT', 'MEDIUM', 'LONG']
const INDEX_DAYS_BACK = 3

/** When (Unix seconds) the result for `h` is expected at the latest: h trading days plus ten days of slack. */
export const expectedEnd = (e: BookEntry, h: 5 | 20): number => e.baseTime + ((h * 7) / 5 + 10) * 86400

/** After this moment (Unix seconds) an entry still open for `h` is given up. */
export const giveUpAt = (e: BookEntry, h: 5 | 20): number => expectedEnd(e, h) + BOOK_GIVE_UP

/** By hand only when every open horizon is past its expected end: giving up drops all of them, and a fresh one would leave the tally. */
export const canGiveUp = (e: BookEntry, open: (5 | 20)[], now: number): boolean => open.length > 0 && open.every((h) => now > expectedEnd(e, h))

const pct = (from: number, to: number): number => (to / from - 1) * 100
const price = (c: { close: number } | undefined): c is { close: number } => !!c && finite(c.close) && c.close > 0

/** Settles an entry `h` bars after the first close past its cut-off; 'pending' until the bars are there (or given up). */
export function settleBook(e: BookEntry, h: 5 | 20, value: Daily, bench: Daily | null, now: number): BookSettlement | 'pending' | 'unsettleable' {
  const wait = () => (now > giveUpAt(e, h) ? 'unsettleable' : 'pending')
  if (value.source !== e.source || (e.bench && bench?.source !== e.benchSource)) return wait()
  const slot = (t: number) => slotOf(t, '1D', e.timeZone)
  // A slot is YYYYMMDD; "3 days back" needs real calendar days across month ends.
  const day = (t: number) => {
    const s = slot(t)
    return Date.UTC(Math.floor(s / 10000), (Math.floor(s / 100) % 100) - 1, s % 100) / 86_400_000
  }
  const base = slot(e.baseTime)
  const i = value.candles.findIndex((c) => slot(c.time) > base)
  const first = value.candles[i]
  const last = value.candles[i + h]
  // i = 0: the history starts after the decision day, so its base bar is unknown.
  if (i <= 0 || !price(first) || !price(last)) return wait()
  let benchRet: number | null = null
  if (e.bench) {
    const cs = bench!.candles
    const exitDay = day(last.time)
    // Index data may lag the value's; a stopped index ends as unsettleable after the give-up time.
    if (!cs.some((c) => day(c.time) >= exitDay)) return wait()
    const near = (d: number) => cs.findLast((c) => day(c.time) <= d && day(c.time) >= d - INDEX_DAYS_BACK)
    const a = near(day(first.time))
    const b = near(exitDay)
    if (price(a) && price(b)) benchRet = pct(a.close, b.close)
  }
  const ret = pct(first.close, last.close)
  return { id: e.id, h, entryTime: first.time, entry: first.close, exitTime: last.time, exit: last.close, ret, benchRet, excess: benchRet === null ? null : ret - benchRet }
}

/** Same basis, same key: methods in METHODS order, parts sorted. */
export const basisKey = (b: BookEntry['basis']): string =>
  `${[...b.methods].sort((x, y) => METHODS.indexOf(x) - METHODS.indexOf(y)).join('+')}|${[...b.parts].sort().join(',')}|v${b.version}`

/** Mean excess return per basis and rating; entries without index only count towards `abs20`. */
export function bookSummary(entries: BookEntry[], settled: BookSettlement[]): BookRow[] {
  const byId = new Map(entries.map((e) => [e.id, e]))
  const rows = new Map<string, BookRow>()
  const rowOf = (e: BookEntry): BookRow => {
    const basis = basisKey(e.basis)
    const key = `${basis}#${e.rating}`
    let r = rows.get(key)
    if (!r) rows.set(key, (r = { basis, rating: e.rating, n5: 0, excess5: 0, n20: 0, excess20: 0, abs20: 0, nAbs20: 0 }))
    return r
  }
  for (const e of entries) rowOf(e)
  for (const s of settled) {
    const e = byId.get(s.id)
    if (!e) continue
    const r = rowOf(e)
    if (s.excess === null) {
      if (s.h === 20) {
        r.abs20 += s.ret
        r.nAbs20++
      }
    } else if (s.h === 5) {
      r.n5++
      r.excess5 += s.excess
    } else {
      r.n20++
      r.excess20 += s.excess
    }
  }
  const mean = (sum: number, n: number) => (n ? sum / n : 0)
  return [...rows.values()]
    .map((r) => ({ ...r, excess5: mean(r.excess5, r.n5), excess20: mean(r.excess20, r.n20), abs20: mean(r.abs20, r.nAbs20) }))
    .sort((a, b) => (a.basis < b.basis ? -1 : a.basis > b.basis ? 1 : RATINGS.indexOf(a.rating) - RATINGS.indexOf(b.rating)))
}

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const rating = (v: unknown): v is Rating => RATINGS.includes(v as Rating)

/** Checks an entry from the book file before it counts. */
export function parseBookEntry(v: unknown): BookEntry | null {
  if (!v || typeof v !== 'object') return null
  const e = v as Record<string, unknown>
  const b = e.basis as Record<string, unknown> | null
  const methods = b?.methods
  const parts = b?.parts
  const ok =
    typeof e.id === 'string' &&
    /^\d{4}-\d{2}-\d{2}_\d{1,15}$/.test(e.id) &&
    BOOKS.includes(e.book as BookKind) &&
    typeof e.symbol === 'string' &&
    SYMBOL_RE.test(e.symbol) &&
    finite(e.asOf, 0) &&
    finite(e.decidedAt, 0) &&
    finite(e.baseTime, 0) &&
    validZone(e.timeZone) &&
    rating(e.rating) &&
    (e.draft === null || rating(e.draft)) &&
    (e.horizon === null || HORIZONS.includes(e.horizon as Horizon)) &&
    text(e.reason, 440) &&
    PROVIDERS.some((p) => p.id === e.provider) &&
    text(e.model, 200) &&
    text(e.source, 40) &&
    (e.bench === null || (typeof e.bench === 'string' && SYMBOL_RE.test(e.bench))) &&
    (e.benchSource === null || text(e.benchSource, 40)) &&
    // An index without its source could never be settled.
    (e.bench === null) === (e.benchSource === null) &&
    !!b &&
    typeof b === 'object' &&
    Array.isArray(methods) &&
    methods.length <= METHODS.length &&
    methods.every((m) => METHODS.includes(m)) &&
    new Set(methods).size === methods.length &&
    Array.isArray(parts) &&
    parts.length <= 20 &&
    parts.every((p) => text(p, 20)) &&
    (b.version === 1 || b.version === 2) &&
    text(e.appVersion, 20)
  if (!ok) return null
  const { id, book, symbol, asOf, decidedAt, baseTime, timeZone, draft, horizon, reason, provider, model, source, bench, benchSource, appVersion } = e
  return {
    id, book, symbol, asOf, decidedAt, baseTime, timeZone, rating: e.rating, draft, horizon, reason, provider, model, source, bench, benchSource,
    basis: { methods: [...methods], parts: [...parts], version: b.version },
    appVersion
  } as BookEntry
}

/** Checks a settlement from the book file; `id` is the entry it belongs to. */
export function parseBookSettlement(v: unknown, id: string): BookSettlement | null {
  const s = v as BookSettlement | null
  const ok =
    !!s &&
    (s.h === 5 || s.h === 20) &&
    finite(s.entryTime, 0) &&
    finite(s.exitTime, 0) &&
    finite(s.entry) &&
    s.entry > 0 &&
    finite(s.exit) &&
    s.exit > 0 &&
    finite(s.ret) &&
    ((s.benchRet === null && s.excess === null) || (finite(s.benchRet) && finite(s.excess)))
  return ok ? { id, h: s.h, entryTime: s.entryTime, entry: s.entry, exitTime: s.exitTime, exit: s.exit, ret: s.ret, benchRet: s.benchRet, excess: s.excess } : null
}
