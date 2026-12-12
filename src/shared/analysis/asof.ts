// The analysis' cut-off date (Stichtag): only what was known then. Pure functions; the fetching lives in
// src/data/analysisData.ts. A past cut-off must never see data from after it (design 2026-12-10, "Datenschicht").
import { wall } from '../calendar.ts'
import type { EventsResult, Filing, InsiderDeal, NewsItem } from '../events.ts'
import { openSessions } from '../market.ts'
import { isCrypto, type Candle } from '../types.ts'

/** What could not be had, with the reason, in the UI language. */
export type Gap = { what: string; reason: string }

/** Daily candles of one value, cut to the cut-off; `source` names who sent them (Binance, Alpaca, Yahoo, Finnhub). */
export type Daily = { symbol: string; candles: Candle[]; currency: string; timeZone?: string; source: string }

export const isGap = (v: unknown): v is Gap => !!v && typeof v === 'object' && 'reason' in v && 'what' in v

/** Whole days a cut-off lies before now (Unix seconds); 1 or more means a past cut-off, a live run is minutes old. */
export const daysBack = (asOf: number, now: number): number => Math.floor((now - asOf) / 86400)

/** Calendar day (YYYY-MM-DD) of a moment, on the exchange's clock. */
export const asOfDay = (asOf: number, timeZone = 'UTC'): string => wall(asOf, timeZone).date

/** Daily bars whose trading day was over at `asOf`: a running day's bar is still moving. */
export function finishedDaily(candles: Candle[], symbol: string, timeZone: string | undefined, asOf: number): Candle[] {
  const done = (c: Candle): boolean => {
    if (!isCrypto(symbol)) {
      const sessions = openSessions(symbol, timeZone, c.time, c.time + 86400)
      // The day's last session counts (Tokyo, Hong Kong and Shanghai pause for lunch); one exchange day spans under 18 h.
      const day = sessions?.filter((x) => x[0] < sessions[0][0] + 18 * 3600)
      if (day?.length) return day[day.length - 1][1] <= asOf
    }
    // Crypto, unknown hours, or a bar on a day without a session: the whole day must be over.
    return c.time + 86400 <= asOf
  }
  return candles.filter(done)
}

/** Insider deals by the day they became public (never the deal's own day), filings by filing day, news by time. */
export function cutEvents(
  r: Pick<EventsResult, 'deals' | 'filings' | 'news'>,
  asOf: number,
  timeZone?: string
): { deals: InsiderDeal[]; filings: Filing[]; news: NewsItem[] } {
  const day = asOfDay(asOf, timeZone)
  return {
    deals: r.deals.filter((d) => d.published <= day),
    filings: r.filings.filter((f) => f.date <= day),
    news: r.news.filter((n) => n.time <= asOf)
  }
}
