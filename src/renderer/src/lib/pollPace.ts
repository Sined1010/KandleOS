import { stockRoute, type StockSource } from '../../../shared/types.ts'

/**
 * Yahoo is asked once per value and round: one value a second on average at most, so 100 values come every 100 s
 * instead of every 15 s (400 requests a minute drew "too many requests").
 * shortcut: a guess, Yahoo publishes no limit; lower it if 429s still come (data/http.ts pauses them meanwhile).
 */
const YAHOO_MS_PER_VALUE = 1_000
/** A longer Yahoo list goes out in portions: 500 values at once (an imported list) had Yahoo refuse, the chart's request too. */
const YAHOO_PORTION = 100
const PORTION_MS = 30_000

export interface PollGroup {
  list: string[]
  ms: number
  /** Milliseconds before its first poll; missing = asked right away. */
  wait?: number
}

/** The poll groups for a list of stocks: Alpaca's at the given pace, Yahoo's at least one second per value and in portions. */
export function pollGroups(list: string[], ms: number, source: StockSource | null, yahooExtra: boolean): PollGroup[] {
  const alpaca = list.filter((s) => stockRoute(source, yahooExtra, s) === 'alpaca')
  const yahoo = list.filter((s) => stockRoute(source, yahooExtra, s) === 'yahoo')
  const slow = Math.max(ms, yahoo.length * YAHOO_MS_PER_VALUE)
  const portions: PollGroup[] = []
  for (let i = 0; i < yahoo.length; i += YAHOO_PORTION)
    portions.push({ list: yahoo.slice(i, i + YAHOO_PORTION), ms: slow, ...(i ? { wait: (i / YAHOO_PORTION) * PORTION_MS } : {}) })
  return [
    ...(alpaca.length ? [{ list: alpaca, ms }] : []),
    ...portions
  ]
}

/** How long the next request has to wait: `burst` of them may go at once, then one every `ms`; unused time counts again. */
export function createPace(burst: number, ms: number): (now: number) => number {
  let until = 0
  return (now) => {
    until = Math.max(until, now) + ms
    return Math.max(0, until - burst * ms - now)
  }
}
