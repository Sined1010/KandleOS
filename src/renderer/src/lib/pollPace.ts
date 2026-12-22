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
/** Between two portions while some values have no price yet, and before asking again; longer than the pause after a 429 (data/http.ts). */
const NEXT_MS = 35_000

/** Whether this many Yahoo values have to be asked in turn: 500 at once (an imported list) had Yahoo refuse, the chart's request too. */
export const inTurn = (yahoo: string[]): boolean => yahoo.length > PORTION

/**
 * Asks for long lists in portions, one at a time, over and over: always the values not asked for longest, new ones
 * first; quickly until each was asked once, then one value a second. It remembers that between lists, so a changed list
 * goes on where the old one was, and a change soon after a portion gets only the share of the time since.
 * `ask` tells whether the source answered; if not, the same values are asked again. Starting a list returns the function
 * that ends it.
 */
export function createTurn(): (list: string[], ask: (portion: string[]) => Promise<boolean>) => () => void {
  const askedIn = new Map<string, number>()
  let count = 0
  let lastAt = -Infinity
  return (list, ask) => {
    let on = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = async () => {
      const since = Date.now() - lastAt
      // Below 0 the clock was set back.
      const n = since >= 0 && since < NEXT_MS ? Math.max(1, Math.floor((PORTION * since) / NEXT_MS)) : PORTION
      const portion = [...list].sort((a, b) => (askedIn.get(a) ?? 0) - (askedIn.get(b) ?? 0)).slice(0, n)
      lastAt = Date.now()
      const ok = await ask(portion)
      if (!on) return
      if (ok) for (const s of portion) askedIn.set(s, ++count)
      timer = setTimeout(next, !ok || list.some((s) => !askedIn.has(s)) ? NEXT_MS : Math.max(NEXT_MS, portion.length * YAHOO_MS_PER_VALUE))
    }
    void next()
    return () => {
      on = false
      clearTimeout(timer)
    }
  }
}

/**
 * Runs `run` for each item: `burst` of them at once, then one every `ms`; quiet time gives the head start back. Items
 * added later go before those still waiting, and `hurry` moves a waiting one to the front.
 */
export function createQueue(run: (item: string) => void, burst: number, ms: number): { add(items: string[]): void; hurry(item: string): void } {
  let waiting: string[] = []
  let left = burst
  let timer: ReturnType<typeof setTimeout> | undefined
  const pump = () => {
    while (left && waiting.length) {
      left--
      run(waiting.shift()!)
    }
    if (left < burst)
      timer ??= setTimeout(() => {
        timer = undefined
        left++
        pump()
      }, ms)
  }
  return {
    add: (items) => {
      waiting = [...items, ...waiting]
      pump()
    },
    hurry: (item) => {
      if (waiting.includes(item)) waiting = [item, ...waiting.filter((x) => x !== item)]
    }
  }
}
