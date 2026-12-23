// Data for the analysis, cut to its cut-off date (Stichtag). All requests go through http(), in the
// fetchers this file calls (stocks.ts, binance.ts, events). Yahoo is only asked when the user chose it: stockCandles
// refuses otherwise.
import { cutEvents, daysBack, finishedDaily, type Daily, type Gap } from '../shared/analysis/asof.ts'
import type { EventsResult, Filing, InsiderDeal, NewsItem, SourceNote } from '../shared/events.ts'
import { t } from '../shared/i18n.ts'
import { cryptoQuoteAsset, isCrypto, stockRoute, type Candle, type CandleData } from '../shared/types.ts'
import { FILING_DAYS, INSIDER_DAYS } from '../shared/analysis/methods.ts'
import { stockSourceNow } from './stocks.ts'

export type Loader = { stock(symbol: string): Promise<CandleData>; binance(symbol: string, limit: number): Promise<Candle[]> }

const SOURCE: Record<string, string> = { binance: 'Binance', alpaca: 'Alpaca', yahoo: 'Yahoo', finnhub: 'Finnhub' }

/** Daily candles of a value up to the cut-off, or why there are none. */
export async function dailyCandles(symbol: string, asOf: number, load: Loader): Promise<Daily | Gap> {
  try {
    if (isCrypto(symbol)) {
      const candles = finishedDaily(await load.binance(symbol, 1000), symbol, undefined, asOf)
      return { symbol, candles, currency: cryptoQuoteAsset(symbol), source: 'Binance' }
    }
    const d = await load.stock(symbol)
    return {
      symbol,
      candles: finishedDaily(d.candles, symbol, d.timezone, asOf),
      currency: d.currency,
      timeZone: d.timezone,
      source: SOURCE[d.provider ?? ''] ?? d.provider ?? ''
    }
  } catch (e) {
    return { what: t('Kurse {symbol}', { symbol }), reason: (e as Error).message || t('Quelle hat nicht geantwortet') }
  }
}

/** The names (as Daily.source) this device loads a value from now. */
export function sourcesOf(symbol: string, hasFinnhub: boolean): string[] {
  if (isCrypto(symbol)) return ['Binance']
  const { source, yahooExtra } = stockSourceNow()
  const route = stockRoute(source, yahooExtra, symbol)
  // With a Finnhub key stockCandles may serve the Yahoo route from Finnhub (a paid plan); its entries are the device's own.
  return route === 'alpaca' ? ['Alpaca'] : route === 'yahoo' ? (hasFinnhub ? ['Yahoo', 'Finnhub'] : ['Yahoo']) : []
}

/** How far back each source reaches from today (finnhub.ts span(), BaFin gives 12 months). */
export const EVENT_DAYS = { insider: 365, filings: 365, news: 30 }

const PART: Record<SourceNote['part'], () => string> = {
  insider: () => t('Insider'),
  filings: () => t('8-K'),
  news: () => t('Nachrichten'),
  flows: () => t('Börsenflüsse')
}
const STATE: Partial<Record<SourceNote['state'], () => string>> = {
  'no-key': () => t('Kein Finnhub-Schlüssel'),
  'no-source': () => t('Für diese Börse gibt es keine offene Quelle.'),
  'no-isin': () => t('Keine ISIN gefunden'),
  error: () => t('Quelle hat nicht geantwortet'),
  'via-pc': () => t('Quelle hat nicht geantwortet')
}

/**
 * Events of a value as known at the cut-off, and what is missing. A part counts as known only when its source was
 * asked and answered (insiders: BaFin or Finnhub; 8-K and news: Finnhub); any other part is missing, so its empty
 * list never reads as "none". Finnhub's news reach back 30 days from today.
 */
export function eventsAsOf(
  r: EventsResult,
  asOf: number,
  now: number,
  timeZone?: string
): { deals: InsiderDeal[]; filings: Filing[]; news: NewsItem[]; gaps: Gap[]; missing: SourceNote['part'][]; source?: EventsResult['source'] } {
  const gaps: Gap[] = []
  const missing: SourceNote['part'][] = []
  for (const part of ['insider', 'filings', 'news'] as const) {
    const asked = part === 'insider' ? r.source !== undefined : r.source === 'Finnhub'
    const note = r.notes.find((n) => n.part === part && n.state !== 'truncated')
    if (asked && !note) continue
    missing.push(part)
    gaps.push({ what: PART[part](), reason: (note && STATE[note.state]?.()) ?? t('Für diese Börse gibt es keine offene Quelle.') })
  }
  const back = daysBack(asOf, now)
  const lose = (part: SourceNote['part'], reason: string) => {
    if (missing.includes(part)) return
    missing.push(part)
    gaps.push({ what: PART[part](), reason })
  }
  // A past cut-off sees news only partly; beyond the window they are gone.
  if (back > EVENT_DAYS.news) lose('news', t('Nachrichten gibt es nur für die letzten 30 Tage'))
  else if (back >= 1) lose('news', t('Nachrichten nur teilweise (die Quelle reicht 30 Tage zurück)'))
  if (back + INSIDER_DAYS > EVENT_DAYS.insider) lose('insider', t('Insider-Meldungen gibt es nur für die letzten 12 Monate'))
  if (back + FILING_DAYS > EVENT_DAYS.filings) lose('filings', t('8-K-Meldungen gibt es nur für die letzten 12 Monate'))
  // A German line without a known ISIN: only the note says that BaFin is its source.
  const bafin = r.notes.some((n) => n.part === 'insider' && n.source === 'BaFin')
  return { ...cutEvents(r, asOf, timeZone), gaps, missing, source: r.source ?? (bafin ? 'BaFin' : undefined) }
}
