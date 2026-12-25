// Which candles a stock chart takes when Yahoo stands in for Alpaca (data/stocks.ts): never both in one chart.
import { openSessions, phaseAt } from '../../../shared/market.ts'
import type { Candle, CandleProvider } from '../../../shared/types.ts'

/**
 * What to do with a page of candles that came for the chart. `stale`: the chart was swapped since it was asked for;
 * `whole`: it was asked for to replace all candles with Alpaca's.
 */
export function pageUse(
  shown: CandleProvider | undefined,
  page: CandleProvider | undefined,
  { stale, whole }: { stale: boolean; whole: boolean }
): 'merge' | 'swap' | 'drop' {
  if (stale) return 'drop'
  if (whole) return page === 'alpaca' ? 'swap' : 'drop'
  if (shown === 'yahoo' && page === 'alpaca') return 'swap'
  return shown === 'alpaca' && page === 'yahoo' ? 'drop' : 'merge'
}

/** Whether a page of day (or longer) bars goes on from the bars shown: after a split all its prices are others. */
export function joins(shown: Candle[], page: Candle[], slot: (time: number) => number): boolean {
  const same = page.length ? shown.find((c) => slot(c.time) === slot(page[0].time)) : undefined
  return !same || Math.abs(page[0].close / same.close - 1) < 0.01
}

/** Whether the last price shown is newer than a page of day (or longer) bars: Alpaca's ends 15 minutes ago (`now` and `quoted` in seconds). */
export const quoteAhead = (page: CandleProvider | undefined, quoted: number | undefined, now: number): boolean => page === 'alpaca' && (quoted ?? 0) > now - 15 * 60

/**
 * Whether the chart should ask for all its candles from Alpaca again: it shows Yahoo's, or it is a day or longer chart
 * that missed prices during an outage (`missed`). Not while Yahoo stands in for the prices.
 */
export const wantsAlpaca = (o: {
  route: 'alpaca' | 'yahoo' | null
  shown: CandleProvider | undefined
  standIn: boolean
  missed: boolean
  seconds: number
}): boolean => o.route === 'alpaca' && !o.standIn && (o.shown === 'yahoo' || (o.missed && o.seconds >= 86400))

/**
 * The time a regular price counts for in the chart: Yahoo stamps the closing price at 16:00 or just after, which would
 * open a candle of its own that Alpaca never sends. It belongs to the session's last one.
 */
export function tickTime(symbol: string, timeZone: string | undefined, time: number): number {
  if ((phaseAt(symbol, timeZone, time) ?? 'open') === 'open') return time
  const session = openSessions(symbol, timeZone, time - 7 * 86400, time)?.at(-1)
  return session ? session[1] - 1 : time
}
