// Decision book: every rating an analysis gives is kept and later settled against the real closes and the index
// after 5 and 20 trading days (with company data also 60 and 120), so KandleOS can say which basis led to good calls. Pure functions; main stores.
import { PROVIDERS, RATINGS, type ProviderId, type Rating } from '../agents.ts'
import { finite, slotOf, validZone } from '../archive.ts'
import { isCrypto, SYMBOL_RE } from '../types.ts'
import type { Daily } from './asof.ts'
import type { MethodId } from './coverage.ts'
import type { Horizon } from './rating.ts'

export type BookKind = 'live' | 'replay' | 'test'
/** Trading days after which an entry is settled. */
export type H = 5 | 20 | 60 | 120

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
  /** Taken over from a phone, and when it arrived (ms): only the PC sets both (phoneImport.ts). */
  from?: 'phone'
  gotAt?: number
  /** Which phone: its pairing id, or FROM_FILE. Only the PC sets it, and no phone hears of it (remoteOps.ts). */
  device?: string
}

/** `device` of what came from a phone's backup file. */
export const FROM_FILE = 'file'
export const isDevice = (v: unknown): v is string => typeof v === 'string' && (v === FROM_FILE || /^[0-9a-f-]{36}$/.test(v))
export const withoutDevice = <T extends { device?: string }>({ device: _, ...rest }: T): Omit<T, 'device'> => rest

/** All returns in percent. */
export interface BookSettlement {
  id: string
  h: H
  entryTime: number
  entry: number
  exitTime: number
  exit: number
  ret: number
  benchRet: number | null
  excess: number | null
  /** Worked out by a phone, as the PC lacks the source, and which one (as BookEntry.device); only the PC sets both. */
  by?: 'phone'
  device?: string
}

export interface BookRow {
  basis: string
  rating: Rating
  n5: number
  excess5: number
  n20: number
  excess20: number
  /** 0 for a basis without company data. */
  n60: number
  excess60: number
  n120: number
  excess120: number
  abs20: number
  /** 20-day settlements without index, the ones `abs20` averages. */
  nAbs20: number
}

/** What `read()` of the book file gives, so `shared` needs no type from `main`. */
export interface BookData {
  entries: BookEntry[]
  settled: BookSettlement[]
  /** `device`: the phone a give-up by hand came from. */
  dropped: { id: string; h: H; manual?: true; device?: string }[]
  /** `writtenAt` in milliseconds, as `decidedAt`. */
  lessons: Record<string, { text: string; model: string; writtenAt: number }>
}

/**
 * What the window gets of a book: the table plus the raw lines it lists.
 * `noSource`: open entries whose price source the PC (phone: the phone, which uses the paired PC's) does not use for the value
 * now. `noPc`: on the phone, the paired PC's entries are missing (never loaded, and not to be had now). `refused`: on the
 * phone, how many of its own entries that PC did not take, by reason (phoneImport.ts Why); they are not among `entries`.
 */
export type BookView = BookData & { rows: BookRow[]; noSource?: string[]; noPc?: true; refused?: { why: string; n: number }[] }

/** Version 2: the rating means the direction of the price itself (version 1 was relative to the market). */
export const BOOK_VERSION = 2

/** After the expected end: an entry still open then is given up. */
export const BOOK_GIVE_UP = 60 * 86400

/** An entry of a phone that arrives later than this after its decision: its first result may have been known by then. */
export const LATE_MS = 5 * 86_400_000
/** Days: the results count from the last bar, so an old one may stand for known results too. Exchanges have holidays, coins none. */
const oldBar = (symbol: string): number => (isCrypto(symbol) ? 3 : 10)
/** Coins: the days between last bar and decision and those until the arrival must not add up either. */
const COIN_LATE_MS = 7 * 86_400_000
/** Such an entry is shown but counts nowhere (tables, tally, lessons): a phone could hand over what it knows came true. */
export const isLate = (e: BookEntry): boolean =>
  e.gotAt !== undefined &&
  (e.gotAt > e.decidedAt + LATE_MS || e.decidedAt - e.baseTime * 1000 > oldBar(e.symbol) * 86_400_000 || (isCrypto(e.symbol) && e.gotAt >= e.baseTime * 1000 + COIN_LATE_MS))

const BOOKS: BookKind[] = ['live', 'replay', 'test']
const METHODS: MethodId[] = ['technical', 'risk', 'compare', 'scenarios', 'rating', 'thesis']
const HORIZONS: Horizon[] = ['SHORT', 'MEDIUM', 'LONG']
const INDEX_DAYS_BACK = 3

/** Version 2 ratings that used company data form one group, whatever else they used. */
export const FUNDAMENTALS_KEY = 'fundamentals|v2'

// A v1 rating meant something else (relative to the market): it stays a plain v1 entry even with company data.
const withFundamentals = (b: BookEntry['basis']): boolean => b.version === 2 && b.parts.includes('fundamentals')

export const isH = (v: unknown): v is H => v === 5 || v === 20 || v === 60 || v === 120

/** Company data is about the longer run, so those entries are also settled after 60 and 120 trading days. */
export const horizonsOf = (e: BookEntry): H[] => (withFundamentals(e.basis) ? [5, 20, 60, 120] : [5, 20])

/** When (Unix seconds) the result for `h` is expected at the latest: h trading days plus ten days of slack. */
export const expectedEnd = (e: BookEntry, h: H): number => e.baseTime + ((h * 7) / 5 + 10) * 86400

/** After this moment (Unix seconds) an entry still open for `h` is given up. */
export const giveUpAt = (e: BookEntry, h: H): number => expectedEnd(e, h) + BOOK_GIVE_UP

/** By hand once an open horizon is past its expected end; giving up drops only those, a fresh one stays in the tally. */
export const canGiveUp = (e: BookEntry, open: H[], now: number): boolean => open.some((h) => now > expectedEnd(e, h))

/** Whether giving up now drops every open horizon (else later ones keep settling), for the confirm text. */
export const givesUpAll = (e: BookEntry, open: H[], now: number): boolean => open.every((h) => now > expectedEnd(e, h))

export const pct = (from: number, to: number): number => (to / from - 1) * 100
const price = (c: { close: number } | undefined): c is { close: number } => !!c && finite(c.close) && c.close > 0

/** Settles an entry `h` bars after the first close past its cut-off; 'pending' until the bars are there (or given up). */
export function settleBook(e: BookEntry, h: H, value: Daily, bench: Daily | null, now: number): BookSettlement | 'pending' | 'unsettleable' {
  const wait = () => (now > giveUpAt(e, h) ? 'unsettleable' : 'pending')
  if (value.source !== e.source || (e.bench && bench?.source !== e.benchSource)) return wait()
  const slot = (t: number) => slotOf(t, '1D', e.timeZone)
  // A slot is YYYYMMDD; "3 days back" needs real calendar days across month ends.
  const day = (t: number) => {
    const s = slot(t)
    return Date.UTC(Math.floor(s / 10000), (Math.floor(s / 100) % 100) - 1, s % 100) / 86_400_000
  }
  // Entries from before dailyCandles read Finnhub's days at the exchange hold a plain date, 00:00 UTC.
  const base = slotOf(e.baseTime, '1D', e.source === 'Finnhub' && e.baseTime % 86400 === 0 ? 'UTC' : e.timeZone)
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
  withFundamentals(b)
    ? FUNDAMENTALS_KEY
    : `${[...b.methods].sort((x, y) => METHODS.indexOf(x) - METHODS.indexOf(y)).join('+')}|${[...b.parts].sort().join(',')}|v${b.version}`

/** Mean excess return per basis and rating; entries without index only count towards `abs20`. */
export function bookSummary(entries: BookEntry[], settled: BookSettlement[]): BookRow[] {
  const byId = new Map(entries.map((e) => [e.id, e]))
  const rows = new Map<string, BookRow>()
  const rowOf = (e: BookEntry): BookRow => {
    const basis = basisKey(e.basis)
    const key = `${basis}#${e.rating}`
    let r = rows.get(key)
    if (!r) rows.set(key, (r = { basis, rating: e.rating, n5: 0, excess5: 0, n20: 0, excess20: 0, n60: 0, excess60: 0, n120: 0, excess120: 0, abs20: 0, nAbs20: 0 }))
    return r
  }
  for (const e of entries) rowOf(e)
  for (const s of settled) {
    const e = byId.get(s.id)
    if (!e || isLate(e)) continue
    const r = rowOf(e)
    if (s.excess === null) {
      if (s.h === 20) {
        r.abs20 += s.ret
        r.nAbs20++
      }
    } else if (s.h === 5) {
      r.n5++
      r.excess5 += s.excess
    } else if (s.h === 20) {
      r.n20++
      r.excess20 += s.excess
    } else if (s.h === 60) {
      r.n60++
      r.excess60 += s.excess
    } else {
      r.n120++
      r.excess120 += s.excess
    }
  }
  const mean = (sum: number, n: number) => (n ? sum / n : 0)
  return [...rows.values()]
    .map((r) => ({ ...r, excess5: mean(r.excess5, r.n5), excess20: mean(r.excess20, r.n20), excess60: mean(r.excess60, r.n60), excess120: mean(r.excess120, r.n120), abs20: mean(r.abs20, r.nAbs20) }))
    .sort((a, b) => (a.basis < b.basis ? -1 : a.basis > b.basis ? 1 : RATINGS.indexOf(a.rating) - RATINGS.indexOf(b.rating)))
}

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const rating = (v: unknown): v is Rating => RATINGS.includes(v as Rating)

/** 2100-01-01. A fixed end, not today: with a clock set back the own entries would drop out of the book. */
const LAST = 4_102_444_800
const before = (v: unknown, end: number): v is number => finite(v, 0) && v <= end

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
    before(e.asOf, LAST) &&
    before(e.decidedAt, LAST * 1000) &&
    // A replay's cut-off lies before the decision; none can lie after it (a day of slack, as for a phone's run).
    e.asOf <= e.decidedAt / 1000 + 86400 &&
    before(e.baseTime, LAST) &&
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
    appVersion,
    ...(e.from === 'phone' && { from: e.from, ...(finite(e.gotAt, 0) && { gotAt: e.gotAt }), ...(isDevice(e.device) && { device: e.device }) })
  } as BookEntry
}

/** Checks a settlement from the book file; `id` is the entry it belongs to. */
export function parseBookSettlement(v: unknown, id: string): BookSettlement | null {
  const s = v as BookSettlement | null
  const ok =
    !!s &&
    isH(s.h) &&
    finite(s.entryTime, 0) &&
    finite(s.exitTime, 0) &&
    finite(s.entry) &&
    s.entry > 0 &&
    finite(s.exit) &&
    s.exit > 0 &&
    finite(s.ret) &&
    ((s.benchRet === null && s.excess === null) || (finite(s.benchRet) && finite(s.excess)))
  return ok ? { id, h: s.h, entryTime: s.entryTime, entry: s.entry, exitTime: s.exitTime, exit: s.exit, ret: s.ret, benchRet: s.benchRet, excess: s.excess, ...(s.by === 'phone' && { by: s.by, ...(isDevice(s.device) && { device: s.device }) }) } : null
}
