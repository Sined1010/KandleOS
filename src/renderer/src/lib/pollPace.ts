import { stockRoute, type StockSource } from '../../../shared/types.ts'

/**
 * Yahoo is asked once per value and round: one value a second on average at most, so 100 values come every 100 s
 * instead of every 15 s (400 requests a minute drew "too many requests").
 * shortcut: a guess, Yahoo publishes no limit; lower it if 429s still come (data/http.ts pauses them meanwhile).
 */
const YAHOO_MS_PER_VALUE = 1_000

/** The poll groups for a list of stocks: Alpaca's at the given pace, Yahoo's at least one second per value. */
export function pollGroups(list: string[], ms: number, source: StockSource | null, yahooExtra: boolean): { list: string[]; ms: number }[] {
  const alpaca = list.filter((s) => stockRoute(source, yahooExtra, s) === 'alpaca')
  const yahoo = list.filter((s) => stockRoute(source, yahooExtra, s) === 'yahoo')
  return [
    ...(alpaca.length ? [{ list: alpaca, ms }] : []),
    ...(yahoo.length ? [{ list: yahoo, ms: Math.max(ms, yahoo.length * YAHOO_MS_PER_VALUE) }] : [])
  ]
}

const PORTION = 100
/** Between two portions of the first round, and before asking again; longer than the pause after a 429 (data/http.ts). */
const NEXT_MS = 35_000

/** Whether this many Yahoo values have to be asked in turn: 500 at once (an imported list) had Yahoo refuse, the chart's request too. */
export const inTurn = (yahoo: string[]): boolean => yahoo.length > PORTION

/**
 * Asks for a long list in portions, one at a time, over and over: the first round quickly, then one value a second.
 * `ask` tells whether the source answered; if not, the same portion is asked again. Returns the function that ends it.
 */
export function pollInTurn(list: string[], ask: (portion: string[]) => Promise<boolean>): () => void {
  let at = 0
  let firstRound = true
  let on = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const next = async () => {
    const portion = list.slice(at, at + PORTION)
    const ok = await ask(portion)
    if (!on) return
    if (ok) at += PORTION
    if (at >= list.length) {
      at = 0
      firstRound = false
    }
    timer = setTimeout(next, firstRound || !ok ? NEXT_MS : Math.max(NEXT_MS, portion.length * YAHOO_MS_PER_VALUE))
  }
  void next()
  return () => {
    on = false
    clearTimeout(timer)
  }
}

/** How long the next request has to wait: `burst` of them may go at once, then one every `ms`; unused time counts again. */
export function createPace(burst: number, ms: number): (now: number) => number {
  let until = 0
  return (now) => {
    until = Math.max(until, now) + ms
    return Math.max(0, until - burst * ms - now)
  }
}
