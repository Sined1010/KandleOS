import { useEffect } from 'react'
import { watchQuotes } from './marketData'
import { dropQuote, setFeedStatus, setQuote, setStandIn, setStockError, useStore } from '../store/useStore'
import { isArmed } from '../../../shared/alarms'
import { t } from '../../../shared/i18n'

/** What the source badge (PC) and the header (phone) say while Yahoo stands in for Alpaca. */
export const standInText = (reason: string): string =>
  t('{reason}. US-Kurse kommen vorübergehend von Yahoo Finance. KandleOS fragt Alpaca regelmäßig an und wechselt von selbst zurück.', { reason })

/** Live prices for the watchlist and the chart symbol (desktop App and phone MobileApp). */
export function useQuoteFeed(): void {
  const symbol = useStore((s) => s.symbol)
  const folders = useStore((s) => s.folders)
  const finnhubKey = useStore((s) => s.finnhubKey)
  const stockSource = useStore((s) => s.stockSource)
  const yahooExtra = useStore((s) => s.yahooExtra)
  // Armed price alarms (phone) need live prices even for symbols off the watchlist.
  const alarmSymbols = useStore((s) => s.alarms.filter(isArmed).map((a) => a.symbol).join(','))
  // The chart symbol joins the quote feed so stock charts get live ticks even when it is not on the watchlist.
  // Sorted: the feed depends on which symbols are watched, not on their order, so reordering the watchlist
  // keeps the Finnhub and Binance connections open instead of reconnecting.
  const feed = [...new Set([...folders.flatMap((f) => f.symbols), symbol, ...(alarmSymbols ? alarmSymbols.split(',') : [])])].sort().join(',')

  // Not with every change of the watchlist: the charts take the notice going for Alpaca being back.
  useEffect(() => setStandIn(null), [stockSource, yahooExtra])
  useEffect(() => {
    // A new source starts without the old error; the next poll tells.
    setStockError(null)
    // A long Yahoo list is asked in portions (lib/pollPace.ts): the open chart and the alarms come first.
    const s = useStore.getState()
    const all = feed.split(',')
    const first = [s.symbol, ...s.alarms.filter(isArmed).map((a) => a.symbol)].filter((x) => all.includes(x))
    return watchQuotes([...new Set([...first, ...all])], finnhubKey, stockSource, yahooExtra, setQuote, setFeedStatus, setStockError, setStandIn, dropQuote)
  }, [feed, finnhubKey, stockSource, yahooExtra])
}
