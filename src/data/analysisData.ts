// Data for the analysis, cut to its cut-off date (Stichtag). All requests go through http(), in the
// fetchers this file calls (stocks.ts, binance.ts, events). Yahoo is only asked when the user chose it: stockCandles
// refuses otherwise.
import { cutEvents, daysBack, finishedDaily, type Daily, type Gap } from '../shared/analysis/asof.ts'
import { fromWall, wall } from '../shared/calendar.ts'
import type { EventsResult, Filing, InsiderDeal, NewsItem, SourceNote } from '../shared/events.ts'
import { t } from '../shared/i18n.ts'
import { cryptoQuoteAsset, isCrypto, stockRoute, type Candle, type CandleData } from '../shared/types.ts'
import { FILING_DAYS, INSIDER_DAYS } from '../shared/analysis/methods.ts'
import type { BookEntry } from '../shared/analysis/book.ts'
import type { Book } from '../shared/analysis/bookStore.ts'
import { finnhubHasNone, stockSourceNow } from './stocks.ts'

export type Loader = { stock(symbol: string): Promise<CandleData>; binance(symbol: string, limit: number): Promise<Candle[]> }

const SOURCE: Record<string, string> = { binance: 'Binance', alpaca: 'Alpaca', yahoo: 'Yahoo', finnhub: 'Finnhub' }

/** Whether a value's prices can come from this source at all (a name as in Daily.source), whichever the device uses now. */
export const canServe = (source: string | null, symbol: string): boolean => (isCrypto(symbol) ? source === 'Binance' : source !== 'Binance' && Object.values(SOURCE).some((s) => s === source))

// Free stock data runs 15 minutes behind (Alpaca), and closing auctions take a few more: until then a day's bar still
// moves after the close, and the book would settle on it for good.
const CLOSE_LAG = 20 * 60

/** Daily candles of a value up to the cut-off, or why there are none. `now`: the real clock, also for a past cut-off. */
export async function dailyCandles(symbol: string, asOf: number, load: Loader, now = Date.now() / 1000): Promise<Daily | Gap> {
  try {
    if (isCrypto(symbol)) {
      const candles = finishedDaily(await load.binance(symbol, 1000), symbol, undefined, asOf)
      return { symbol, candles, currency: cryptoQuoteAsset(symbol), source: 'Binance' }
    }
    const d = await load.stock(symbol)
    // Finnhub's day is a plain date at 00:00 UTC; read in New York that would be the evening before.
    const candles = d.provider === 'finnhub' ? d.candles.map((c) => ({ ...c, time: fromWall(wall(c.time, 'UTC').date, 0, d.timezone ?? 'UTC') })) : d.candles
    return {
      symbol,
      candles: finishedDaily(candles,symbol, d.timezone, Math.min(asOf, now - CLOSE_LAG)),
      currency: d.currency,
      timeZone: d.timezone,
      source: SOURCE[d.provider ?? ''] ?? d.provider ?? ''
    }
  } catch (e) {
    return { what: t('Kurse {symbol}', { symbol }), reason: (e as Error).message || t('Quelle hat nicht geantwortet') }
  }
}

/** The source answered that it has no such value (stocks.ts, alpaca.ts, binance.ts), not that it is disturbed or refuses. */
const notThere = (e: unknown, symbol: string): boolean => {
  const { message } = e as Error
  return /HTTP (400|404|422)\)?$/.test(message) || message === t('Symbol nicht gefunden – Tipp: Firmenname in die Suche eingeben') || message === t('Keine Kursdaten für {symbol}', { symbol })
}

/**
 * For one settling: loads as `via` and notes which values their source answered for, with prices (then: who sent them)
 * or with "not there". Giving up is for good and the PC's word counts for the phone too, so `book` gives up no entry
 * over any other error (no network, 429, 5xx): it stays open for the next time.
 */
export function sourceWatch(via: Loader) {
  const answered = new Map<string, string | undefined>()
  const noted = <T>(symbol: string, prices: Promise<T>, by: (d: T) => string | undefined) =>
    prices.then(
      (d) => (answered.set(symbol, by(d)), d),
      (e) => {
        if (notThere(e, symbol)) answered.set(symbol, undefined)
        throw e
      }
    )
  const load: Loader = {
    stock: (s) => noted(s, via.stock(s), (d) => d.provider),
    binance: (s, limit) => noted(s, via.binance(s, limit), () => undefined)
  }
  // stockCandles swallows Finnhub's errors and asks Yahoo: only prices from Finnhub, or its "no data", show that it answered.
  const clear = (symbol: string, source: string | null) => answered.has(symbol) && (source !== 'Finnhub' || answered.get(symbol) === 'finnhub' || finnhubHasNone(symbol))
  return {
    load,
    /** `stopped`: the sources may be other ones by now. */
    book: (b: Book, stopped = () => false): Book => {
      // Each call of `due` copies all open entries: asked again for every one given up, a full book took half a minute.
      const open = new Map<string, BookEntry>()
      const due: Book['due'] = async (symbol) => {
        const es = await b.due(symbol)
        for (const e of es) open.set(e.id, e)
        return es
      }
      return {
        ...b,
        due,
        settle: async (id, h, r) => {
          const e = r === 'unsettleable' && (open.get(id) ?? (await due()).find((x) => x.id === id))
          if (e && (stopped() || !(clear(e.symbol, e.source) && (e.bench === null || clear(e.bench, e.benchSource))))) return
          await b.settle(id, h, r)
        }
      }
    }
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
