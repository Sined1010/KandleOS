import { askAgain, http, type HttpRes } from './http.ts'
import {
  alpacaAsset,
  alpacaCandles,
  alpacaHasKeys,
  alpacaQuotes,
  alpacaSearch,
  alpacaSplitFactor,
  outageOf,
  outageText,
  warmAlpaca
} from './alpaca.ts'
import { createStandIn, yahooDown } from './standIn.ts'
import { asOfDay, type Gap } from '../shared/analysis/asof.ts'
import type { ArchiveEntry } from '../shared/archive.ts'
import { isinFromCusip, looksLikeWkn, warmXetra, xetraOfWkn, wikidataIsin, wknOf, xetraIds } from './isin.ts'
import { matchCoins, mergeHits, withPrices } from '../shared/search.ts'
import { periodIndex, timeZoneForSymbol } from '../shared/calendar.ts'
import { getLang, t, type Lang } from '../shared/i18n.ts'
import { phaseAt, sessionOpen } from '../shared/market.ts'
import { aggregate, aggregateMonths, snapLast } from '../shared/candles.ts'
import { firstWhole, sectionWindow } from '../shared/history.ts'
import { aliasName, cleanName, COINS, findAliases } from '../shared/names.ts'
import {
  alpacaKnows,
  cryptoQuoteAsset,
  finnhubSymbol,
  isCrypto,
  stockRoute,
  SYMBOL_RE,
  TF_MONTHS,
  TF_SECONDS,
  yahooSymbol,
  type Candle,
  type CandleData,
  type CandleProvider,
  type CompanyInfo,
  type OlderRequest,
  type Quote,
  type SearchKind,
  type SearchResult,
  type StockQuotes,
  type StockSource,
  type Timeframe
} from '../shared/types.ts'

// Chosen by the user on first start or in the settings; the window tells main (see index.ts).
let source: StockSource | null = null
// With Alpaca: whether Yahoo fills in what Alpaca does not have (indices, commodities, other exchanges).
let yahooExtra = false
export function setStockSource(s: unknown, extra?: unknown): void {
  const before = { source, yahooExtra }
  if (s === 'alpaca' || s === 'yahoo' || s === 'none') source = s
  yahooExtra = source === 'alpaca' && extra === true
  // The window tells its source again on every start; only a change ends Yahoo standing in.
  if (before.source === source && before.yahooExtra === yahooExtra) return
  standIn.reset()
  candlesDown = null
}

/** The price source the window last set (the analysis checks its coverage against it). */
export const stockSourceNow = (): { source: StockSource | null; yahooExtra: boolean } => ({ source, yahooExtra })

const yahooOn = () => source === 'yahoo' || yahooExtra
const viaAlpaca = (symbol: string) => stockRoute(source, yahooExtra, symbol) === 'alpaca'

/** Yahoo standing in for Alpaca's prices; candles are decided per request (candlesOrYahoo). */
const standIn = createStandIn({ allowed: () => yahooExtra, alpaca: alpacaQuotes, yahoo: (s) => yahooQuote(s) })
/** Alpaca's last failure to send candles: for a minute the next chart goes to Yahoo without waiting for it again. */
let candlesDown: { at: number; error: Error; lang: Lang } | null = null
const CANDLES_DOWN_MS = 60_000

const yahooTicker = (symbol: string) => encodeURIComponent(yahooSymbol(symbol))

const sourceOff = () =>
  new Error(t('Aktienkurse sind ausgeschaltet. In den Einstellungen eine Datenquelle für Aktien wählen.'))

// 2h/4h are built from hourly bars, quarters, half-years and years from monthly bars (see stockCandles).
// The first load asks for Yahoo's own range (counted on its clock, in sessions); each older section for
// `days` days (0 = all).
const YAHOO: Record<Timeframe, [interval: string, range: string, days: number]> = {
  '1m': ['1m', '5d', 5],
  '5m': ['5m', '1mo', 30],
  '15m': ['15m', '1mo', 30],
  '30m': ['30m', '1mo', 30],
  '1h': ['60m', '6mo', 182],
  '2h': ['60m', '1y', 365],
  '4h': ['60m', '1y', 365],
  '1D': ['1d', '5y', 1826],
  '1W': ['1wk', '10y', 3652],
  '1M': ['1mo', 'max', 0],
  '3M': ['1mo', 'max', 0],
  '6M': ['1mo', 'max', 0],
  '12M': ['1mo', 'max', 0]
}
// Yahoo refuses intraday spans reaching further back than this many days (HTTP 422).
const YAHOO_CAP: Record<string, number> = { '1m': 8, '5m': 60, '15m': 60, '30m': 60, '60m': 730 }

/**
 * End of a section that reaches through the bar at `before`: a section's first bar may be cut at its
 * start, so the next older section brings a whole copy of it (see prependOlder). Yahoo leaves out bars
 * that end after period2, and an hour starting at :30 ends past its 2h/4h bucket, so one bar size more is
 * asked for; finish() drops what lies past `before`.
 */
const through = (before: number, tf: Timeframe) => before + 2 * TF_SECONDS[tf]

/** 2h/4h are built from hours: starting on a bucket edge keeps the oldest bar whole. */
const aligned = (from: number, tf: Timeframe) => (tf === '2h' || tf === '4h' ? firstWhole(from, TF_SECONDS[tf]) : from)
const FINNHUB: Record<Timeframe, [resolution: string, days: number]> = {
  '1m': ['1', 5],
  '5m': ['5', 30],
  '15m': ['15', 30],
  '30m': ['30', 30],
  '1h': ['60', 180],
  '2h': ['60', 365],
  '4h': ['60', 365],
  '1D': ['D', 1825],
  '1W': ['W', 3650],
  '1M': ['M', 18250],
  '3M': ['M', 18250],
  '6M': ['M', 18250],
  '12M': ['M', 18250]
}

async function getJson(url: string, headers: Record<string, string> = {}): Promise<any> {
  // Yahoo rejects requests without a browser-like user agent.
  // A redirect keeps custom headers, so with the Finnhub key it is not followed (the 3xx fails below).
  const redirect = headers['X-Finnhub-Token'] ? 'manual' : undefined
  const res = await http(url, { headers: { 'User-Agent': 'Mozilla/5.0', ...headers }, redirect, timeoutMs: 10_000 })
  if (res.status === 404) throw new Error(t('Symbol nicht gefunden – Tipp: Firmenname in die Suche eingeben'))
  if (!res.ok) throw new Error(`${new URL(url).host} HTTP ${res.status}`)
  return res.json()
}

// shortcut: Binance's USDT pairs are kept for the session (one request of about 200 KB); a coin listed later shows
// after a restart.
let pairs: Promise<Set<string>> | null = null

/**
 * All symbols traded against USDT on Binance, so search only offers coins whose chart can load. The book ticker
 * rather than the price list: delisted pairs keep their last price there, but have no bid.
 */
function binancePairs(): Promise<Set<string>> {
  pairs ??= http('https://api.binance.com/api/v3/ticker/bookTicker', { timeoutMs: 10_000 })
    .then(async (res) => {
      if (!res.ok) throw new Error(`Binance HTTP ${res.status}`)
      const list: unknown = await res.json()
      if (!Array.isArray(list)) throw new Error('Binance: no list')
      return new Set(
        list.filter((p) => Number(p?.bidPrice) > 0).map((p) => String(p.symbol)).filter((s) => s.endsWith('USDT') && SYMBOL_RE.test(s))
      )
    })
    .catch((e) => {
      pairs = null
      throw e
    })
  return pairs
}

/** The promise's value if it comes within `ms`, else (or on an error) the fallback; the promise itself runs on. */
function within<T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  return Promise.race([p.catch(() => fallback), new Promise<F>((r) => setTimeout(() => r(fallback), ms))])
}

const yahooKind: Record<string, SearchKind> = {
  EQUITY: 'stock',
  ETF: 'etf',
  MUTUALFUND: 'fund',
  CRYPTOCURRENCY: 'crypto',
  INDEX: 'index',
  FUTURE: 'future',
  CURRENCY: 'currency'
}

/**
 * The search box got the focus: the lists the search matches against start loading now rather than with the first
 * search, which would wait up to 2 s for Binance's pairs (a phone on mobile data takes that long). `wkn`: a digit was
 * typed, so a WKN may follow and the Xetra list (5 MB, slow on a phone) loads too; the search waits only 3 s for it.
 */
export function warmSearch(wkn = false): void {
  void binancePairs().catch(() => {})
  if (source === 'alpaca' && alpacaHasKeys()) warmAlpaca()
  if (wkn && yahooOn()) warmXetra()
}

export async function searchSymbols(query: unknown): Promise<SearchResult[]> {
  if (typeof query !== 'string' || !query.trim() || query.length > 40) return []
  // Neither list may hold up the search: a slow Binance leaves only the common coins, a slow Xetra list (5 MB on its
  // first load) only the plain search. Both keep loading for the next search.
  const listed = within(binancePairs(), 2000, null)
  // With Alpaca as the source, hits Alpaca has no prices for (OTC) are left out; Yahoo's home listing then leads.
  const priced = (hits: SearchResult[]) => withPrices(hits, source === 'alpaca' ? 'alpaca' : 'yahoo')
  const alpaca = source === 'alpaca' ? alpacaSearch(query).then(priced, () => []) : Promise.resolve([])
  if (!yahooOn()) {
    const [us, list] = await Promise.all([alpaca, listed])
    return mergeHits(query, us, matchCoins(query, list, COINS))
  }
  // A WKN is also searched as its ISIN, which Yahoo knows; the Xetra list maps one to the other. Its Xetra listing
  // comes first, as Yahoo may answer with another exchange only (A0RPWH → London).
  const q = query.trim().toUpperCase()
  const byWkn = looksLikeWkn(q)
    ? within(xetraOfWkn(q), 3000, undefined).then(async (x) =>
        x && SYMBOL_RE.test(x.mnemonic + '.DE') ? { x, hits: await yahooSearch(x.isin).catch(() => []) } : undefined
      )
    : Promise.resolve(undefined)
  const [us, yahoo, wkn, list] = await Promise.all([alpaca, yahooSearch(query).catch(() => []), byWkn, listed])
  const found = wkn
    ? [{ symbol: wkn.x.mnemonic + '.DE', name: wkn.hits[0]?.name ?? q, exchange: 'XETRA', kind: wkn.hits[0]?.kind }, ...wkn.hits, ...yahoo]
    : yahoo
  const coins = matchCoins(query, list, COINS)
  // Alpaca's US hits first, then Yahoo's for everything else (a US symbol from Yahoo is the same symbol). Yahoo's
  // coins only when Binance trades them; without Binance's list none, as their charts may not load.
  return mergeHits(query, [...us, ...priced(found).filter((f) => f.kind !== 'crypto' || list?.has(f.symbol))], coins)
}

async function yahooSearch(query: string): Promise<SearchResult[]> {
  // German names for futures and indices come first; Yahoo's search does not know them.
  const curated: SearchResult[] = findAliases(query).map((a) => ({
    symbol: a.symbol,
    name: t(a.name),
    exchange: a.symbol.endsWith('=F') ? 'Future' : 'Index',
    kind: a.symbol.endsWith('=F') ? 'future' : 'index'
  }))
  let found: SearchResult[] = []
  // 20 rather than 10: the search filter (stocks, ETFs, crypto) then still has hits of each kind.
  const ask = async (q: string): Promise<any[]> =>
    (await getJson(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=20&newsCount=0&listsCount=0`)).quotes ?? []
  const typed = query.trim()
  // BRK.B finds only its options there, BRK-B the share. SAP.D may be SAP.DE half typed, so only the exact share counts.
  const share = /^[a-z]+\.[a-z]$/i.test(typed) ? yahooSymbol(typed.toUpperCase()) : typed
  try {
    const [exact, hits] = await Promise.all([share.includes('-') && share !== typed ? ask(share).catch(() => []) : [], ask(typed)])
    found = [...exact.filter((q) => q.symbol === share), ...hits].flatMap((q: any): SearchResult[] => {
      if (typeof q.symbol !== 'string') return []
      const crypto = q.quoteType === 'CRYPTOCURRENCY'
      // Crypto charts come from Binance, so Yahoo's BTC-USD becomes the BTCUSDT pair.
      const symbol = crypto ? q.symbol.replace(/-USD$/, 'USDT') : q.symbol
      if (!SYMBOL_RE.test(symbol) || crypto !== isCrypto(symbol) || curated.some((c) => c.symbol === symbol)) return []
      const name = aliasName(symbol) ?? cleanName(String(q.longname ?? q.shortname ?? ''), crypto)
      return [{ symbol, name, exchange: crypto ? 'Binance' : (q.exchDisp ?? ''), kind: Object.hasOwn(yahooKind, q.quoteType) ? yahooKind[q.quoteType] : undefined }]
    })
  } catch (e) {
    // Curated hits still work offline or when Yahoo is down.
    if (!curated.length) throw e
  }
  return [...curated, ...found]
}

function checkArgs(symbol: unknown, key: unknown): [string, string] {
  if (typeof symbol !== 'string' || !SYMBOL_RE.test(symbol)) throw new Error(t('Ungültiges Symbol: {symbol}', { symbol: String(symbol) }))
  return [symbol, typeof key === 'string' && /^[A-Za-z0-9]{1,64}$/.test(key) ? key : '']
}

// The key goes in a header, not the URL, so it never shows up in proxy or server logs.
const finnhubAuth = (key: string) => ({ 'X-Finnhub-Token': key })

async function finnhubCandles(symbol: string, tf: Timeframe, key: string, before?: number): Promise<Candle[]> {
  const [res, days] = FINNHUB[tf]
  const [from, to] = sectionWindow(days, before, Math.floor(Date.now() / 1000))!
  const d = await getJson(
    `https://finnhub.io/api/v1/stock/candle?symbol=${finnhubSymbol(symbol)}&resolution=${res}` +
      `&from=${aligned(from, tf)}&to=${before === undefined ? to : through(before, tf)}`,
    finnhubAuth(key)
  )
  // At the start of its history Finnhub answers "no_data".
  if (before !== undefined && d.s === 'no_data') return []
  if (d.s !== 'ok') throw new Error(`Finnhub: ${d.s ?? d.error}`)
  return d.t.map((t: number, i: number) => ({
    time: t,
    open: d.o[i],
    high: d.h[i],
    low: d.l[i],
    close: d.c[i],
    volume: d.v[i]
  }))
}

/** Yahoo's exchange time zone, if it is one the runtime knows (it ends up in Intl.DateTimeFormat). */
function validTimeZone(tz: unknown): string | undefined {
  if (typeof tz !== 'string') return undefined
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
    return tz
  } catch {
    return undefined
  }
}

/**
 * Until the market opens Yahoo's range=… ends with the last trading day; only an explicit span has today's pre-market.
 * Null outside it. The span ends tomorrow: with a slow device clock it would end before the latest bars.
 */
const preMarketSpan = (symbol: string, now: number, from: number): string | null =>
  phaseAt(symbol, timeZoneForSymbol(symbol), now) === 'pre' ? `period1=${from}&period2=${now + 86400}` : null

async function yahooCandles(symbol: string, tf: Timeframe, extended = false, before?: number): Promise<CandleData> {
  const [interval, range, days] = YAHOO[tf]
  const now = Math.floor(Date.now() / 1000)
  let span: string
  if (before === undefined) {
    // With range=max Yahoo silently coarsens long histories (monthly becomes quarterly); an explicit span does not.
    span = range === 'max' ? `period1=0&period2=${now}` : ((extended && preMarketSpan(symbol, now, aligned(now - days * 86400, tf))) || `range=${range}`)
  } else {
    // Older sections end at a bar's time, not the local clock (which may be off); only Yahoo's cap uses it.
    const window = sectionWindow(days, before, now, YAHOO_CAP[interval])
    if (!window) return { candles: [], currency: '', provider: 'yahoo' }
    span = `period1=${aligned(window[0], tf)}&period2=${through(before, tf)}`
  }
  const d = await getJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${yahooTicker(symbol)}?interval=${interval}&${span}` +
      (extended ? '&includePrePost=true' : '')
  )
  const r = d.chart?.result?.[0]
  if (before !== undefined && !r?.timestamp) return { candles: [], currency: '', provider: 'yahoo' }
  if (!r?.timestamp) throw new Error(t('Keine Kursdaten für {symbol}', { symbol }))
  const q = r.indicators.quote[0]
  const out: Candle[] = []
  r.timestamp.forEach((t: number, i: number) => {
    // Yahoo pads gaps with nulls and can repeat the live bar's timestamp.
    if (q.open[i] == null || q.close[i] == null || (out.length && t <= out[out.length - 1].time)) return
    out.push({ time: t, open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], volume: q.volume[i] ?? 0 })
  })
  const timezone = validTimeZone(r.meta?.exchangeTimezoneName) ?? timeZoneForSymbol(symbol)
  // Weekly and monthly data end with an extra bar stamped "now" holding only today's trading, while the
  // running week's or month's bar already includes it; keeping both would show the period twice.
  const [prev, live] = out.slice(-2)
  if (before === undefined && live && interval !== '1d' && !interval.endsWith('m')) {
    const zone = timezone ?? 'UTC'
    const samePeriod =
      interval === '1wk'
        ? live.time - prev.time < 7 * 86400
        : periodIndex(live.time, 1, zone) === periodIndex(prev.time, 1, zone)
    if (samePeriod) out.pop()
  }
  // Should the running day come twice too, at the open and as of now, they are one bar (not seen in a real answer yet).
  if (before === undefined && live && interval === '1d' && asOfDay(live.time, timezone ?? 'UTC') === asOfDay(prev.time, timezone ?? 'UTC'))
    out.splice(-2, 2, { ...prev, high: Math.max(prev.high, live.high), low: Math.min(prev.low, live.low), close: live.close, volume: Math.max(prev.volume, live.volume) })
  const candles = before === undefined && interval.endsWith('m') ? snapLast(out, parseInt(interval) * 60) : out
  return { candles, currency: currencyOf(r.meta), timezone, provider: 'yahoo' }
}

/** Product of all splits strictly after `day` (YYYY-MM-DD in `zone`) from Yahoo's chart events. */
export async function yahooSplitFactor(symbol: string, day: string, sleep?: (ms: number) => Promise<void>, zone = 'America/New_York'): Promise<number | Gap> {
  const what = t('Splits')
  try {
    const d = await askAgain(() => getJson(
      `https://query1.finance.yahoo.com/v8/finance/chart/${yahooTicker(symbol)}?interval=1d` +
        `&period1=${Math.floor(Date.parse(day) / 1000)}&period2=${Math.floor(Date.now() / 1000)}&events=split`
    ), sleep)
    const r = d.chart?.result?.[0]
    if (!r) return { what, reason: t('Splits nicht bekannt') }
    let factor = 1
    for (const s of Object.values(r.events?.splits ?? {}) as any[]) {
      if (!(s?.numerator > 0) || !(s?.denominator > 0) || typeof s.date !== 'number') continue
      if (asOfDay(s.date, zone) > day) factor *= s.numerator / s.denominator
    }
    return Math.round(factor * 1e4) / 1e4
  } catch {
    // The raw error is untranslated and may carry a status code or a local path.
    return { what, reason: t('Quelle hat nicht geantwortet') }
  }
}

/** The split-factor fetcher for the source a price series came from (Daily.source), if it can tell. */
export function splitFactorFor(source: string): ((symbol: string, day: string, zone?: string) => Promise<number | Gap>) | null {
  return source === 'Alpaca' ? alpacaSplitFactor : source === 'Yahoo' ? (symbol, day, zone) => yahooSplitFactor(symbol, day, undefined, zone) : null
}

/** RunDeps.splitFactor for PC and phone: a source that cannot tell (Finnhub) gives a gap, never a factor of 1. `zone`: the exchange's, which dates its splits. */
export const splitFactorOf = (symbol: string, day: string, source: string, zone?: string): Promise<number | Gap> =>
  splitFactorFor(source)?.(symbol, day, zone) ?? Promise.resolve({ what: t('Splits'), reason: t('Splits nicht bekannt') })

/**
 * Splits since a forecast was made (a factor, 1 without any), to settle it on today's prices; null when the source did not
 * tell. Days count at the exchange: Tokyo opens while New York still has the day before.
 */
export async function splitsSince(e: Pick<ArchiveEntry, 'symbol' | 'provider' | 'createdAt' | 'timeZone'>, now = Date.now() / 1000): Promise<number | null> {
  // shortcut: Finnhub's candles (paid keys only) come without splits, so one still counts as a miss there; ask Finnhub's split endpoint if that matters.
  if (e.provider !== 'alpaca' && e.provider !== 'yahoo') return 1
  // shortcut: a forecast made on the split day before the source rewrote its prices counts as made after it; compare the base with that day's bar if that shows up.
  const day = asOfDay(e.createdAt, e.timeZone)
  if (day === asOfDay(now, e.timeZone)) return 1
  const f = await (e.provider === 'alpaca' ? alpacaSplitFactor(e.symbol, day) : yahooSplitFactor(e.symbol, day, undefined, e.timeZone))
  if (typeof f !== 'number') return null
  // Alpaca's factor comes from prices rounded to the cent: a trace is no split.
  return Math.abs(f - 1) > 0.01 ? f : 1
}

/**
 * Yahoo's closing point after 16:00 (snapLast makes a bar of it) put into the session's last bar, as Alpaca has it: as a
 * bar of its own it would fire an alarm set after the close, only because the two closing prices differ.
 */
function closeInSession(symbol: string, d: CandleData): CandleData {
  const [prev, last] = d.candles.slice(-2)
  if (!last || (phaseAt(symbol, d.timezone, last.time) ?? 'open') === 'open') return d
  const whole = { ...prev, high: Math.max(prev.high, last.high), low: Math.min(prev.low, last.low), close: last.close }
  return { ...d, candles: [...d.candles.slice(0, -2), whole] }
}

/** Candles of a value Alpaca serves, from Yahoo while Alpaca is down. The bars then all come from Yahoo. */
async function candlesOrYahoo(symbol: string, tf: Timeframe, extended: boolean): Promise<CandleData> {
  const down = standIn.reason()
  // A clock set back would keep the pause for long: only a failure within the last minute counts.
  // Its text is in the language of then: after a change Alpaca is asked again.
  const age = candlesDown?.lang === getLang() ? Date.now() - candlesDown.at : -1
  let error = age >= 0 && age < CANDLES_DOWN_MS ? candlesDown!.error : down !== null ? new Error(outageText(down)) : null
  if (!error) {
    try {
      const data = await alpacaCandles(symbol, tf, extended)
      candlesDown = null
      return data
    } catch (e) {
      const kind = outageOf(e)
      if (kind === null || kind === 'unknown') throw e
      error = e as Error
      // Asked again after waiting for Alpaca: the user may have unticked Yahoo meanwhile.
      if (!yahooExtra || !viaAlpaca(symbol)) throw e
      candlesDown = { at: Date.now(), error, lang: getLang() }
    }
  }
  try {
    const data = await yahooCandles(symbol, tf, extended)
    return finish(!extended && TF_SECONDS[tf] < 86400 ? closeInSession(symbol, data) : data, tf)
  } catch (e) {
    console.warn(`Yahoo-Kerzen für ${symbol}:`, (e as Error).message)
    throw error
  }
}

/** `standIn` (only true counts): Yahoo may send the candles while Alpaca is down. The AI analysis never sets it. */
export async function stockCandles(
  symbolArg: unknown,
  tfArg: unknown,
  keyArg: unknown,
  extendedArg?: unknown,
  olderArg?: unknown,
  standInArg?: unknown
): Promise<CandleData> {
  const [symbol, key] = checkArgs(symbolArg, keyArg)
  if (typeof tfArg !== 'string' || !(tfArg in YAHOO)) throw new Error(t('Ungültiger Timeframe: {tf}', { tf: String(tfArg) }))
  const tf = tfArg as Timeframe
  // Pre-market and after-hours candles exist for intraday bars only.
  const extended = extendedArg === true && TF_SECONDS[tf] < 86400
  const older = checkOlder(olderArg)
  if (older) {
    // A section before the oldest bar comes from the source that sent the first one, without falling back.
    if (older.provider === 'alpaca' && viaAlpaca(symbol)) return alpacaCandles(symbol, tf, extended, older.before)
    const data =
      older.provider === 'finnhub' && key && !extended && yahooOn()
          ? { candles: await finnhubCandles(symbol, tf, key, older.before), currency: '', provider: 'finnhub' as const }
          : older.provider === 'yahoo' && yahooOn()
            ? await yahooCandles(symbol, tf, extended, older.before)
            : null
    if (!data) throw sourceOff()
    return finish(data, tf, older.before)
  }
  if (viaAlpaca(symbol)) return standInArg === true && yahooExtra ? candlesOrYahoo(symbol, tf, extended) : alpacaCandles(symbol, tf, extended)
  if (!yahooOn()) throw sourceOff()
  let data: CandleData | undefined
  if (tf === '1D') noneAtFinnhub.delete(symbol)
  if (key && !extended && key !== candlesDenied) {
    try {
      const candles = await finnhubCandles(symbol, tf, key)
      // Finnhub candles carry no currency; Yahoo's quote metadata does.
      const meta = await yahooMeta(symbol).catch(() => null)
      // Finnhub candles carry no exchange time zone: take Yahoo's, else derive it from the ticker suffix.
      const timezone = validTimeZone(meta?.exchangeTimezoneName) ?? timeZoneForSymbol(symbol)
      data = { candles, currency: currencyOf(meta), timezone, provider: 'finnhub' }
    } catch (e) {
      const msg = (e as Error).message
      // shortcut: one refusal (the free plan has no candles) stops the tries for this key until restart, also for
      // US listings a paid plan might serve; Yahoo serves those too.
      if (/HTTP 40[13]\b/.test(msg)) candlesDenied = key
      if (tf === '1D' && msg === 'Finnhub: no_data') noneAtFinnhub.add(symbol)
      console.warn(`Finnhub-Kerzen für ${symbol} nicht verfügbar, nutze Yahoo:`, msg)
    }
  }
  data ??= await yahooCandles(symbol, tf, extended)
  return finish(data, tf)
}
// The Finnhub key that was refused candles: each try would cost a round trip (up to 10 s) before Yahoo.
let candlesDenied = ''
// Yahoo's answer hides Finnhub's: only this tells a value Finnhub no longer has from a disturbed Finnhub.
const noneAtFinnhub = new Set<string>()
/** Whether Finnhub answered the last request for this value's daily candles with "no data". */
export const finnhubHasNone = (symbol: string): boolean => noneAtFinnhub.has(symbol)

/** Builds the longer candle sizes from the source's bars; a section keeps only bars up to `before`. */
function finish(data: CandleData, tf: Timeframe, before = Infinity): CandleData {
  const months = TF_MONTHS[tf]
  const candles =
    months && months > 1
      ? aggregateMonths(data.candles, months, data.timezone)
      : tf === '2h' || tf === '4h'
        ? // On the exchange's clock, from the session open (US 9:30, 13:30; Xetra 9:00, 13:00, 17:00).
          aggregate(data.candles, TF_SECONDS[tf], (sessionOpen(data.timezone) ?? 0) % TF_SECONDS[tf], data.timezone)
        : data.candles
  return { ...data, candles: candles.filter((c) => c.time <= before) }
}

/** The renderer's request for an older section, checked: it crosses from the window into main. */
function checkOlder(arg: unknown): OlderRequest | undefined {
  if (arg === undefined || arg === null) return undefined
  const { before, provider } = arg as Partial<OlderRequest>
  // A day of slack for a local clock that runs ahead.
  if (typeof before !== 'number' || !Number.isFinite(before) || before <= 0 || before > Date.now() / 1000 + 86400)
    throw new Error(t('Ungültiger Zeitpunkt'))
  return { before, provider: PROVIDERS.includes(provider as CandleProvider) ? provider : undefined }
}
const PROVIDERS: CandleProvider[] = ['alpaca', 'yahoo', 'finnhub']

/** Validates the key with one cheap request. Returns null if it works, otherwise a user-facing reason. */
export async function finnhubCheck(keyArg: unknown): Promise<string | null> {
  const [, key] = checkArgs('AAPL', keyArg)
  if (!key) return t('Ungültiges Key-Format')
  try {
    const res = await http('https://finnhub.io/api/v1/quote?symbol=AAPL', { headers: finnhubAuth(key), redirect: 'manual', timeoutMs: 10_000 })
    if (res.status === 401 || res.status === 403) return t('API-Key ungültig')
    // Rate-limited is not rejected: the key is fine, and the live stream does not count against the limit.
    return res.ok || res.status === 429 ? null : `Finnhub HTTP ${res.status}`
  } catch {
    return t('Finnhub nicht erreichbar')
  }
}

async function yahooMeta(symbol: string): Promise<any> {
  const d = await getJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`
  )
  const m = d.chart?.result?.[0]?.meta
  if (!m?.regularMarketPrice) throw new Error(t('Yahoo: kein Kurs für {symbol}', { symbol }))
  return m
}

/** Display name for a watchlist symbol, or null if the data source does not know it. */
export async function symbolName(symbolArg: unknown): Promise<string | null> {
  const [symbol] = checkArgs(symbolArg, '')
  const crypto = isCrypto(symbol)
  if (source !== 'yahoo') {
    if (crypto) return COINS[symbol.slice(0, -cryptoQuoteAsset(symbol).length)] ?? null
    if (viaAlpaca(symbol)) return alpacaAsset(symbol).then((a) => a?.name || null, () => null)
    if (!yahooOn()) return null
  }
  // Yahoo lists coins against USD (BTC-USD), not as exchange pairs (BTCUSDT).
  const lookup = crypto ? `${symbol.slice(0, -cryptoQuoteAsset(symbol).length)}-USD` : symbol
  try {
    const m = await yahooMeta(lookup)
    const name = aliasName(symbol) ?? cleanName(String(m.longName ?? m.shortName ?? ''), crypto)
    return name || null
  } catch {
    return null
  }
}

async function yahooQuote(symbol: string): Promise<Quote> {
  // 5-minute bars including pre- and after-market: the metadata holds the regular session,
  // the last bar the latest extended-hours price.
  const ask = (span: string) =>
    getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${yahooTicker(symbol)}?interval=5m&${span}&includePrePost=true`)
  const now = Math.floor(Date.now() / 1000)
  const early = preMarketSpan(symbol, now, now - 86400)
  let d = await ask(early ?? 'range=1d')
  // Funds come without previousClose, and chartPreviousClose belongs to the span asked for: after a weekend it is the price itself.
  if (early && d.chart?.result?.[0]?.meta?.previousClose == null) d = await ask('range=1d')
  const r = d.chart?.result?.[0]
  const m = r?.meta
  if (!m?.regularMarketPrice) throw new Error(t('Yahoo: kein Kurs für {symbol}', { symbol }))
  const price: number = m.regularMarketPrice
  const prev = m.previousClose ?? m.chartPreviousClose ?? price
  const timezone = validTimeZone(m.exchangeTimezoneName)
  const quote: Quote = { price, changePct: (price / prev - 1) * 100, time: m.regularMarketTime, prevClose: prev, timezone }
  const times: number[] = r.timestamp ?? []
  const closes: (number | null)[] = r.indicators?.quote?.[0]?.close ?? []
  let i = times.length - 1
  while (i >= 0 && closes[i] == null) i--
  const phase = i >= 0 ? phaseAt(symbol, timezone ?? timeZoneForSymbol(symbol), times[i]) : null
  if (phase === 'pre' || phase === 'post') {
    const ext = closes[i] as number
    quote.ext = { phase, price: ext, changePct: (ext / price - 1) * 100, time: times[i] }
  }
  return quote
}

/**
 * Latest prices; `error` says why the source sent none (Alpaca key rejected, offline, Yahoo refusing), for the source
 * badge. Never from Finnhub: its free plan has 60 calls a minute, which its live stream and the events need.
 * `standIn` says why Yahoo stands in for Alpaca (null: it does not), `gone` whose price to take off the screen; both
 * are left out when no value of Alpaca's was asked for.
 */
export async function stockQuotes(symbols: unknown): Promise<StockQuotes> {
  const out: Record<string, Quote> = {}
  let error: string | null = null
  let alpacaSide: Pick<StockQuotes, 'standIn' | 'gone'> = {}
  if (!Array.isArray(symbols)) return { quotes: out, error }
  const alpaca = symbols.filter((s) => typeof s === 'string' && SYMBOL_RE.test(s) && viaAlpaca(s))
  // With the Yahoo extra its symbols come in their own, slower poll group (renderer lib/pollPace.ts).
  const yahoo = yahooOn() ? symbols.filter((s) => !alpaca.includes(s)) : []
  let yahooError: string | undefined
  const refused: string[] = []
  await Promise.all([
    // One failing source must not drop the other's prices.
    alpaca.length &&
      standIn.quotes(alpaca).then((a) => {
        Object.assign(out, a.quotes)
        error = a.error
        alpacaSide = { standIn: a.standIn, gone: a.gone }
      }),
    ...yahoo.map(async (s) => {
      try {
        const [symbol] = checkArgs(s, '')
        out[symbol] = await yahooQuote(symbol)
      } catch (e) {
        const err = e as Error
        console.warn(err.message)
        if (yahooDown(err)) {
          yahooError = err.message
          refused.push(s as string)
        }
      }
    })
  ])
  // Yahoo refusing every symbol (rate limit, down): say so, or the watchlist and alarms would freeze unnoticed.
  if (yahooError && yahoo.every((s) => !out[s as string])) error ??= yahooError
  return { quotes: out, error, ...alpacaSide, ...(refused.length && { refused }) }
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const raw = (v: any): number | undefined => num(v?.raw)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
// The window opens https links only (see index.ts), and shows the host: text that is no address would stop it there.
const https = (v: unknown): string | undefined => {
  const url = str(v)?.replace(/^http:\/\//, 'https://').match(/^https:\/\/\S+$/)?.[0]
  return url && URL.canParse(url) ? url : undefined
}
/** Yahoo's currency goes beside the facts of an analysis: only a code (USD, GBp), never other text. */
const currencyOf = (meta: any): string => (typeof meta?.currency === 'string' && /^[A-Za-z]{3}$/.test(meta.currency) ? meta.currency : '')

/** Company profile for the info button: Finnhub with a key, otherwise (and for what Finnhub lacks) Yahoo if switched on. */
export async function companyInfo(symbolArg: unknown, keyArg: unknown): Promise<CompanyInfo> {
  const [symbol, key] = checkArgs(symbolArg, keyArg)
  if (isCrypto(symbol)) throw new Error(t('Infos gibt es nur für Aktien.'))
  // The numbers are extra: a slow or unreachable source must not hold back the panel.
  const ids = Promise.race([securityIds(symbol), new Promise<{}>((r) => setTimeout(() => r({}), 5000))])
  const [info, found] = await Promise.all([profile(symbol, key), ids])
  return { ...info, ...found }
}

async function profile(symbol: string, key: string): Promise<CompanyInfo> {
  // Finnhub's free plan covers US listings only; indices, commodities and other exchanges fall through to Yahoo.
  const finnhub = key && alpacaKnows(symbol) ? await finnhubInfo(symbol, key).catch(() => null) : null
  if (finnhub) return finnhub
  if (!yahooOn()) {
    throw new Error(
      key
        ? t('Finnhub hat keine Infos zu {symbol}.', { symbol })
        : t('Für Infos einen Finnhub-Key eintragen oder Yahoo Finance einschalten (Einstellungen).')
    )
  }
  return yahooInfo(symbol)
}

/** ISIN (and WKN) from the most exact source that has the symbol; none if unsure or a source fails. */
async function securityIds(symbol: string): Promise<Pick<CompanyInfo, 'isin' | 'wkn' | 'idSource'>> {
  if (/[\^=]/.test(symbol)) return {} // indices, futures, currencies
  const [, base, suffix = ''] = symbol.match(/^(.+?)(?:\.([A-Z]{1,2}))?$/)!
  try {
    if (alpacaKnows(symbol) && alpacaHasKeys()) {
      const isin = isinFromCusip((await alpacaAsset(symbol).catch(() => undefined))?.cusip)
      if (isin) return { isin, idSource: 'Alpaca' }
    }
    if (suffix === 'DE' || suffix === 'F') {
      const x = await xetraIds(base).catch(() => undefined)
      if (x) return { ...x, idSource: 'Deutsche Börse' }
    }
    // A US share class is written BRK-B at Yahoo; anything else after a dot is an exchange suffix.
    const isin = await wikidataIsin(alpacaKnows(symbol) ? symbol : base, alpacaKnows(symbol) ? '' : suffix)
    return isin ? { isin, wkn: wknOf(isin), idSource: 'Wikidata' } : {}
  } catch (e) {
    console.warn((e as Error).message)
    return {}
  }
}

async function finnhubInfo(symbol: string, key: string): Promise<CompanyInfo | null> {
  const [p, m] = await Promise.all([
    getJson(`https://finnhub.io/api/v1/stock/profile2?symbol=${finnhubSymbol(symbol)}`, finnhubAuth(key)),
    getJson(`https://finnhub.io/api/v1/stock/metric?symbol=${finnhubSymbol(symbol)}&metric=all`, finnhubAuth(key)).catch(() => null)
  ])
  if (!str(p?.name)) return null
  const k = m?.metric ?? {}
  const cap = num(p.marketCapitalization)
  return {
    source: 'Finnhub',
    name: str(p.name),
    sector: str(p.finnhubIndustry),
    country: str(p.country),
    exchange: str(p.exchange),
    currency: str(p.currency),
    // Finnhub reports millions.
    marketCap: cap && cap * 1e6,
    website: https(p.weburl),
    ipo: str(p.ipo),
    pe: num(k.peTTM ?? k.peBasicExclExtraTTM),
    dividendYield: num(k.dividendYieldIndicatedAnnual),
    beta: num(k.beta),
    high52: num(k['52WeekHigh']),
    low52: num(k['52WeekLow'])
  }
}

// quoteSummary wants a session cookie and its crumb; both are fetched once and renewed when Yahoo rejects them.
let yahooSession: Promise<{ cookie: string; crumb: string }> | null = null
const cookiesOf = (res: HttpRes | null) => res?.setCookies ?? []
function yahooAuth(): Promise<{ cookie: string; crumb: string }> {
  yahooSession ??= (async () => {
    const opts = { headers: { 'User-Agent': 'Mozilla/5.0' }, timeoutMs: 10_000 }
    // fc.yahoo.com answers 404 but sets the session cookie; failing here is fine, the crumb request sets one too.
    const jar = cookiesOf(await http('https://fc.yahoo.com', { ...opts, redirect: 'manual' }).catch(() => null))
    const res = await http('https://query1.finance.yahoo.com/v1/test/getcrumb', {
      ...opts,
      headers: { ...opts.headers, Cookie: jar.join('; ') }
    })
    const crumb = (await res.text()).trim()
    if (!res.ok || !/^\S{1,64}$/.test(crumb)) throw new Error(`Yahoo HTTP ${res.status}`)
    return { cookie: [...jar, ...cookiesOf(res)].join('; '), crumb }
  })().catch((e) => {
    yahooSession = null
    throw e
  })
  return yahooSession
}

async function yahooInfo(symbol: string, retry = true): Promise<CompanyInfo> {
  const { cookie, crumb } = await yahooAuth()
  let d: any
  try {
    d = await getJson(
      `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${yahooTicker(symbol)}` +
        `?modules=assetProfile,price,summaryDetail&crumb=${encodeURIComponent(crumb)}`,
      { Cookie: cookie }
    )
  } catch (e) {
    // An expired crumb answers 401; get a new session once.
    if (!retry || !/HTTP 401/.test((e as Error).message)) throw e
    yahooSession = null
    return yahooInfo(symbol, false)
  }
  const r = d.quoteSummary?.result?.[0]
  if (!r) throw new Error(t('Yahoo hat keine Infos zu {symbol}.', { symbol }))
  const p = r.assetProfile ?? {}
  const pr = r.price ?? {}
  const sd = r.summaryDetail ?? {}
  const dy = raw(sd.dividendYield)
  return {
    source: 'Yahoo Finance',
    name: str(pr.longName) ?? str(pr.shortName),
    description: str(p.longBusinessSummary),
    sector: str(p.sectorDisp) ?? str(p.sector),
    industry: str(p.industryDisp) ?? str(p.industry),
    country: str(p.country),
    exchange: str(pr.exchangeName),
    currency: str(pr.currency),
    marketCap: raw(pr.marketCap) ?? raw(sd.marketCap),
    employees: num(p.fullTimeEmployees),
    website: https(p.website),
    pe: raw(sd.trailingPE),
    dividendYield: dy && dy * 100,
    beta: raw(sd.beta),
    high52: raw(sd.fiftyTwoWeekHigh),
    low52: raw(sd.fiftyTwoWeekLow)
  }
}

/** The company description for an analysis: only with Yahoo as the source or as Alpaca's extra; never throws, never Finnhub. */
export async function yahooDescription(symbol: string, sleep?: (ms: number) => Promise<void>): Promise<string | Gap> {
  const what = t('Firmenbeschreibung')
  if (!yahooOn()) return { what, reason: t('Nur mit Yahoo als Kursquelle oder Ergänzung') }
  try {
    return (await askAgain(() => yahooInfo(symbol), sleep)).description ?? { what, reason: t('Yahoo hat keinen Text dazu') }
  } catch {
    // The raw error may carry a status code or a path, and the sheet may go to a cloud model.
    return { what, reason: t('Quelle hat nicht geantwortet') }
  }
}
