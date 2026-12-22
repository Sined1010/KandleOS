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

/** So long without a portion (the PC slept, the phone app was in the background): the prices shown are old. */
const BREAK_MS = 180_000

/**
 * Asks for long lists in portions, one at a time, over and over: always the values not asked for longest, new ones
 * first; quickly until each was asked once, then one value a second. It remembers that between lists, so a changed list
 * goes on where the old one was, and a change soon after a portion gets only the share of the time since.
 * `first` (the open chart, the alarms) are in the list's first portion in any case. `ask` answers with the values the
 * source refused: all of them are asked again, a few of them once more. Starting a list returns the function that ends it.
 */
export function createTurn(): (list: string[], first: string[], ask: (portion: string[]) => Promise<string[]>) => () => void {
  const askedIn = new Map<string, number>()
  const refusedOnce = new Set<string>()
  let count = 0
  let lastAt = -Infinity
  return (list, first, ask) => {
    let on = true
    let ahead = first
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = async () => {
      const since = Date.now() - lastAt
      if (since > BREAK_MS) {
        askedIn.clear()
        ahead = first
      }
      // Below 0 the clock was set back.
      const n = since >= 0 && since < NEXT_MS ? Math.max(1, Math.floor((PORTION * since) / NEXT_MS)) : PORTION
      const longest = [...list].sort((a, b) => (askedIn.get(a) ?? 0) - (askedIn.get(b) ?? 0))
      const portion = [...new Set([...ahead, ...longest])].slice(0, n)
      lastAt = Date.now()
      const refused = new Set(await ask(portion))
      const down = refused.size === portion.length
      // Also when the list changed meanwhile: the prices are used all the same (marketData.ts).
      if (!down)
        for (const s of portion) {
          if (refused.has(s) && !refusedOnce.has(s)) refusedOnce.add(s)
          else {
            refusedOnce.delete(s)
            askedIn.set(s, ++count)
          }
        }
      if (!on) return
      if (!down) ahead = []
      timer = setTimeout(next, down || list.some((s) => !askedIn.has(s)) ? NEXT_MS : Math.max(NEXT_MS, portion.length * YAHOO_MS_PER_VALUE))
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
      waiting = [...new Set([...items, ...waiting])]
      pump()
    },
    hurry: (item) => {
      if (waiting.includes(item)) waiting = [item, ...waiting.filter((x) => x !== item)]
    }
  }
}

/** Collects values and stores them together, as each store draws the whole list: the first after `soon` ms, then one store every `every` ms. */
export function createBatch<T>(save: (found: Record<string, T>) => void, soon: number, every: number): (key: string, value: T) => void {
  let found: Record<string, T> = {}
  let timer: ReturnType<typeof setTimeout> | undefined
  let savedAt = -Infinity
  return (key, value) => {
    found[key] = value
    timer ??= setTimeout(() => {
      const now = found
      found = {}
      timer = undefined
      savedAt = Date.now()
      save(now)
    }, Math.min(every, Math.max(soon, savedAt + every - Date.now())))
  }
}
