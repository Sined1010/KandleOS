// Whether a market is trading right now, from fixed trading hours per exchange plus the holiday and
// early-close rules in calendar.ts. Times are wall-clock seconds after midnight in the exchange's zone.
import { earlyClose, fromWall, isHoliday, nextDate, wall, weekday } from './calendar.ts'
import { isCrypto } from './types.ts'

export type Phase = 'open' | 'pre' | 'post' | 'break' | 'closed'

export interface MarketStatus {
  phase: Phase
  /** Closed on a weekday because of an exchange holiday. */
  holiday?: boolean
  /** When the phase changes next (unix seconds) and to what; missing for markets that never close. */
  next?: { time: number; phase: Phase }
}

interface Hours {
  open: number
  close: number
  /** Extended hours before and after the regular session (US only). */
  pre?: number
  post?: number
  /** Midday break of Asian exchanges. */
  lunch?: [number, number]
}

const h = (hours: number, minutes = 0) => hours * 3600 + minutes * 60
const EU: Hours = { open: h(9), close: h(17, 30) }

// shortcut: regular sessions of the main exchanges per Yahoo time zone; add a zone here to get a status for it.
const EXCHANGES: Record<string, Hours> = {
  'America/New_York': { open: h(9, 30), close: h(16), pre: h(4), post: h(20) },
  'America/Toronto': { open: h(9, 30), close: h(16) },
  'Europe/Berlin': EU, // XETRA
  'Europe/London': { open: h(8), close: h(16, 30) },
  'Europe/Paris': EU,
  'Europe/Amsterdam': EU,
  'Europe/Brussels': EU,
  'Europe/Lisbon': { open: h(8), close: h(16, 30) },
  'Europe/Madrid': EU,
  'Europe/Rome': EU,
  'Europe/Vienna': EU,
  'Europe/Zurich': EU,
  'Asia/Tokyo': { open: h(9), close: h(15, 30), lunch: [h(11, 30), h(12, 30)] },
  'Asia/Hong_Kong': { open: h(9, 30), close: h(16), lunch: [h(12), h(13)] },
  'Asia/Shanghai': { open: h(9, 30), close: h(15), lunch: [h(11, 30), h(13)] },
  'Asia/Kolkata': { open: h(9, 15), close: h(15, 30) },
  'Australia/Sydney': { open: h(10), close: h(16) }
}

// German regional exchanges (Frankfurt, Munich, Stuttgart, ...) trade far longer than XETRA.
const GERMAN_FLOORS = new Set(['F', 'MU', 'SG', 'BE', 'DU', 'HM', 'HA'])

interface Schedule {
  /** Names these hours: symbols with the same ones share their years (openYear). */
  id: string
  zone: string
  phase: (date: string, sec: number) => Phase
  /** Seconds of day at which the phase may change on that date. */
  edges: (date: string) => number[]
}

/** Start of the regular session (seconds after local midnight) of the main exchange in a zone, if known. */
export const sessionOpen = (timeZone: string | undefined): number | undefined => (timeZone ? EXCHANGES[timeZone]?.open : undefined)

function exchange(zone: string, hours: Hours): Schedule {
  const today = (date: string): Hours | null => {
    if (weekday(date) % 6 === 0 || isHoliday(zone, date)) return null
    const early = earlyClose(zone, date)
    // After an early close the US evening session ends four hours later, as on a normal day.
    return early === undefined ? hours : { ...hours, close: early, post: hours.post && early + h(4) }
  }
  return {
    id: `${zone} ${hours.open} ${hours.close}`,
    zone,
    phase: (date, sec) => {
      const d = today(date)
      if (!d) return 'closed'
      if (d.lunch && sec >= d.lunch[0] && sec < d.lunch[1]) return 'break'
      if (sec >= d.open && sec < d.close) return 'open'
      if (d.pre !== undefined && sec >= d.pre && sec < d.open) return 'pre'
      if (d.post !== undefined && sec >= d.close && sec < d.post) return 'post'
      return 'closed'
    },
    edges: (date) => {
      const d = today(date)
      return d ? [d.pre, d.open, ...(d.lunch ?? []), d.close, d.post].filter((s) => s !== undefined) : []
    }
  }
}

// CME Globex (futures, GC=F): Sunday 18:00 to Friday 17:00 New York time, with a break 17:00-18:00 on weekdays.
// shortcut: CME holiday sessions are not modelled.
const FUTURES: Schedule = {
  id: 'futures',
  zone: 'America/New_York',
  phase: (date, sec) => {
    const wd = weekday(date)
    if (wd === 6 || (wd === 0 && sec < h(18)) || (wd === 5 && sec >= h(17))) return 'closed'
    return wd !== 0 && sec >= h(17) && sec < h(18) ? 'break' : 'open'
  },
  edges: () => [h(17), h(18)]
}

// Currencies (EURUSD=X) trade around the clock from Sunday 17:00 to Friday 17:00 New York time.
const FOREX: Schedule = {
  id: 'forex',
  zone: 'America/New_York',
  phase: (date, sec) => {
    const wd = weekday(date)
    return wd === 6 || (wd === 0 && sec < h(17)) || (wd === 5 && sec >= h(17)) ? 'closed' : 'open'
  },
  edges: () => [h(17)]
}

function scheduleFor(symbol: string, timeZone: string | undefined): Schedule | null {
  if (symbol.endsWith('=F')) return FUTURES
  if (symbol.endsWith('=X')) return FOREX
  if (!timeZone) return null
  const suffix = /\.([A-Z]{1,2})$/.exec(symbol)?.[1]
  if (suffix && GERMAN_FLOORS.has(suffix)) return exchange(timeZone, { open: h(8), close: h(22) })
  const hours = EXCHANGES[timeZone]
  return hours ? exchange(timeZone, hours) : null
}

/**
 * Session start of the exchange a share trades on: the app builds its 1h/2h/4h bars from it (stocks.ts finish).
 * Undefined for crypto, futures, currencies, German floor trading and unknown hours.
 */
export function shareOpen(symbol: string, timeZone: string | undefined): number | undefined {
  if (isCrypto(symbol) || /=[FX]$/.test(symbol)) return undefined
  const suffix = /\.([A-Z]{1,2})$/.exec(symbol)?.[1]
  return suffix && GERMAN_FLOORS.has(suffix) ? undefined : sessionOpen(timeZone)
}

/** Session phase of a symbol at time `t` (unix seconds); null when its exchange hours are unknown. */
export function phaseAt(symbol: string, timeZone: string | undefined, t: number): Phase | null {
  if (isCrypto(symbol)) return 'open'
  const s = scheduleFor(symbol, timeZone)
  if (!s) return null
  const { date, sec } = wall(t, s.zone)
  return s.phase(date, sec)
}

/** 1900 to 2100: beyond year 9999 a loop over the days would never end. */
const HOURS_FROM = -2_208_988_800
const HOURS_TO = 4_102_444_800

/** Sorted intervals; one that starts where the last one ended continues it (futures and currencies trade across midnight). */
function join(out: [number, number][], start: number, end: number): void {
  const prev = out[out.length - 1]
  if (prev && prev[1] === start) prev[1] = end
  else out.push([start, end])
}

// Each year of an exchange once: a long line would otherwise walk through thousands of days for every table.
const years = new Map<string, { open: [number, number][]; seconds: number }>()
function openYear(s: Schedule, year: number): { open: [number, number][]; seconds: number } {
  const key = `${s.id} ${year}`
  const known = years.get(key)
  if (known) return known
  const open: [number, number][] = []
  for (let d = `${year}-01-01`; d.startsWith(`${year}-`); d = nextDate(d)) {
    const cuts = [0, ...s.edges(d)]
    for (let i = 0; i < cuts.length; i++) {
      if (s.phase(d, cuts[i]) !== 'open') continue
      const start = fromWall(d, cuts[i], s.zone)
      const end = i + 1 < cuts.length ? fromWall(d, cuts[i + 1], s.zone) : fromWall(nextDate(d), 0, s.zone)
      if (start < end) join(open, start, end)
    }
  }
  const made = { open, seconds: open.reduce((n, [x, y]) => n + y - x, 0) }
  years.set(key, made)
  return made
}
const yearOf = (t: number, zone: string): number => Number(wall(t, zone).date.slice(0, 4))

/**
 * Regular trading time of a symbol between `from` and `to` (unix seconds) as sorted `[start, end)` intervals, cut to
 * the window. Pre-/after-market and midday breaks do not count. Crypto trades always; null when the hours are unknown,
 * also outside HOURS_FROM to HOURS_TO (times from a foreign file or device).
 */
export function openSessions(symbol: string, timeZone: string | undefined, from: number, to: number): [number, number][] | null {
  if (isCrypto(symbol)) return from < to ? [[from, to]] : []
  if (!(from >= HOURS_FROM && to <= HOURS_TO)) return null
  const s = scheduleFor(symbol, timeZone)
  if (!s) return null
  const out: [number, number][] = []
  if (from >= to) return out
  for (let y = yearOf(from, s.zone); y <= yearOf(to, s.zone); y++)
    for (const [a, b] of openYear(s, y).open) if (b > from && a < to) join(out, Math.max(from, a), Math.min(to, b))
  return out
}

/**
 * How many seconds the symbol trades between `from` and `to` (from <= to); null when its hours are unknown. Beyond
 * HOURS_FROM and HOURS_TO it goes on evenly at the share of the nearest year, so a line drawn that far keeps its slope.
 */
export function openSeconds(symbol: string, timeZone: string | undefined, from: number, to: number): number | null {
  if (isCrypto(symbol)) return to - from
  const s = scheduleFor(symbol, timeZone)
  if (!s) return null
  const share = (y: number) => openYear(s, y).seconds / (365 * 86_400)
  const before = Math.min(to, HOURS_FROM) - from
  const after = to - Math.max(from, HOURS_TO)
  let sum = (before > 0 ? before * share(1900) : 0) + (after > 0 ? after * share(2099) : 0)
  const [lo, hi] = [Math.max(from, HOURS_FROM), Math.min(to, HOURS_TO)]
  if (!(lo < hi)) return sum
  const [first, last] = [yearOf(lo, s.zone), yearOf(hi, s.zone)]
  for (let y = first; y <= last; y++) {
    const { open, seconds } = openYear(s, y)
    if (y > first && y < last) sum += seconds
    else for (const [a, b] of open) sum += Math.max(0, Math.min(hi, b) - Math.max(lo, a))
  }
  return sum
}

/** Trading status of a symbol at `now` (unix seconds); null when its exchange hours are unknown. */
export function marketStatus(symbol: string, timeZone: string | undefined, now = Date.now() / 1000): MarketStatus | null {
  if (isCrypto(symbol)) return { phase: 'open' }
  const s = scheduleFor(symbol, timeZone)
  if (!s) return null
  const { date, sec } = wall(now, s.zone)
  const phase = s.phase(date, sec)
  const holiday = phase === 'closed' && weekday(date) % 6 !== 0 && isHoliday(s.zone, date)
  // The next change is at one of the coming days' session edges (or a midnight); two weeks cover any closure.
  for (let d = date, i = 0; i < 14; d = nextDate(d), i++) {
    for (const edge of [0, ...s.edges(d)]) {
      const time = fromWall(d, edge, s.zone)
      if (time <= now) continue
      const after = s.phase(d, edge)
      if (after !== phase) return { phase, holiday, next: { time, phase: after } }
    }
  }
  return { phase, holiday }
}
