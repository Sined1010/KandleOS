export const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1D', '1W', '1M', '3M', '6M', '12M'] as const
export type Timeframe = (typeof TIMEFRAMES)[number]

// shortcut: month-based candles are taken as 30 days per month here (drawing math beyond the data only);
// bar edges, live ticks and the forecast axis use real calendar months via TF_MONTHS.
export const TF_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '2h': 7200,
  '4h': 14400,
  '1D': 86400,
  '1W': 604800,
  '1M': 2592000,
  '3M': 7776000,
  '6M': 15552000,
  '12M': 31104000
}

/** Calendar months per candle for month-based timeframes (quarters, half-years and years start in January). */
export const TF_MONTHS: Partial<Record<Timeframe, number>> = { '1M': 1, '3M': 3, '6M': 6, '12M': 12 }

/**
 * Not the name of a field every object has (__proto__, constructor): looked up in names or quotes, such a symbol gives
 * that field instead of nothing, and showing it breaks the whole window.
 */
export const plainKey = (s: string): boolean => !(s in {})
// What a symbol and an id may be in a sync key (UNIT_KEY, sync.ts). Wider than SYMBOL_RE: nothing a user has may fall out.
export const keySymbol = (s: unknown): s is string => typeof s === 'string' && /^[^:\s]{1,40}$/.test(s) && plainKey(s)
export const keyId = (s: unknown): s is string => typeof s === 'string' && /^[^:\s]{1,200}$/.test(s)

/** End of 2100 (seconds): far past any real time, well inside what a date can hold. A fixed bound, so a clock set back drops nothing. */
export const MAX_TIME = 4_133_980_800

const MAX_DEPTH = 20
/** Whether data from outside is nested deeper than any of ours. Level by level, never by recursion: no depth can crash it. */
export function tooDeep(v: unknown): boolean {
  let level = [v]
  for (let d = 0; level.length; d++) {
    if (d > MAX_DEPTH) return true
    level = level.flatMap((x) => (x && typeof x === 'object' ? Object.values(x) : [])).filter((x) => x && typeof x === 'object')
  }
  return false
}

/** JSON with object keys sorted, so equal content is an equal string. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'
  if (v && typeof v === 'object')
    return (
      '{' +
      Object.keys(v)
        .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + stable((v as Record<string, unknown>)[k]))
        .join(',') +
      '}'
    )
  return JSON.stringify(v)
}

/** Button label; month candles read "1Mo", "3Mo", ... so they are not confused with the range presets (1M, 3M, 6M). */
export const tfLabel = (tf: Timeframe): string => (TF_MONTHS[tf] ? tf + 'o' : tf)

/** Chronos-2 needs some history to work with; fewer candles give no forecast. */
export const FORECAST_MIN_BARS = 32

/**
 * How many of Chronos-2's 64 forecast steps are shown: at most `max` (the chosen forecast length), at most a
 * quarter of the history the model saw (a short history says little about the far future) and at most five
 * years ahead for month-based candles.
 */
export function forecastSteps(tf: Timeframe, bars: number, max = 64): number {
  const months = TF_MONTHS[tf]
  return Math.min(max, 64, Math.floor(bars / 4), months ? Math.floor(60 / months) : 64)
}

/** time = bar open in UTC seconds */
export interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface Quote {
  price: number
  changePct: number
  time: number
  prevClose?: number
  /** IANA time zone of the exchange, when the quote source names it (Yahoo). */
  timezone?: string
  /**
   * Latest pre-market or after-hours price (US stocks), shown next to the regular one; `changePct` is
   * relative to the regular close `price`.
   */
  ext?: { phase: 'pre' | 'post'; price: number; changePct: number; time: number }
  /**
   * The source changed (data/standIn.ts) and `price` is from before that: alarms leave it alone until the next regular
   * trade, as the two sources' closing prices differ a little.
   */
  held?: true
}

/** Answer to a poll of stock prices (data/stocks.ts stockQuotes). */
export interface StockQuotes {
  quotes: Record<string, Quote>
  error: string | null
  standIn?: string | null
  gone?: string[]
  /** Values Yahoo refused or did not answer for (not those it does not know). */
  refused?: string[]
}

/** Where stock prices come from: Alpaca (own key), Yahoo Finance (unofficial, opt-in) or none (crypto only). */
export type StockSource = 'alpaca' | 'yahoo' | 'none'

/**
 * Indices, futures, currencies and foreign listings (^GSPC, GC=F, EURUSD=X, SAP.DE) are not on Alpaca. One-letter
 * suffixes are Frankfurt, London, Tokyo and TSX Venture (BMW.F, VOD.L, 7203.T); other letters are US share classes (BRK.B).
 */
export const alpacaKnows = (symbol: string): boolean => !/[\^=]/.test(symbol) && !/\.([A-Z]{2,}|[FLTV])$/.test(symbol)

/** Yahoo writes US share classes with a dash (BRK-B; BRK.B is not found); other suffixes are exchanges. */
export const yahooSymbol = (symbol: string): string => (alpacaKnows(symbol) ? symbol.replace('.', '-') : symbol)

/** Finnhub writes them with a dot (BRK.B). */
export const finnhubSymbol = (symbol: string): string => (alpacaKnows(symbol) ? symbol.replace('-', '.') : symbol)

/** Which source serves a stock symbol, null with stocks off. With Alpaca, the Yahoo extra takes what Alpaca lacks. */
export function stockRoute(source: StockSource | null, yahooExtra: boolean, symbol: string): 'alpaca' | 'yahoo' | null {
  if (source === 'alpaca') return yahooExtra && !alpacaKnows(symbol) ? 'yahoo' : 'alpaca'
  return source === 'yahoo' ? 'yahoo' : null
}

/** What a search hit is: shown as a tag and used by the search filter. */
export type SearchKind = 'stock' | 'etf' | 'fund' | 'crypto' | 'index' | 'future' | 'currency'

export interface SearchResult {
  symbol: string
  name: string
  exchange: string
  kind?: SearchKind
}

/** What the info button shows about a stock; every field is optional because the sources differ. */
export interface CompanyInfo {
  source: 'Finnhub' | 'Yahoo Finance'
  name?: string
  /** What the company does; Yahoo only, in English. */
  description?: string
  sector?: string
  industry?: string
  country?: string
  exchange?: string
  currency?: string
  /** In `currency` units. */
  marketCap?: number
  employees?: number
  /** https only, so the window can open it. */
  website?: string
  /** Date of the IPO, YYYY-MM-DD (Finnhub only). */
  ipo?: string
  pe?: number
  /** In percent. */
  dividendYield?: number
  beta?: number
  high52?: number
  low52?: number
  isin?: string
  /** German securities number; for Xetra listings and German ISINs. */
  wkn?: string
  /** Where ISIN and WKN come from (see data/isin.ts). */
  idSource?: 'Alpaca' | 'Deutsche Börse' | 'Wikidata'
}

/**
 * A symbol as a folder name. CON, PRN, AUX, NUL, COM1, LPT1 … are device names on Windows, not folders; CON and PRN
 * are real tickers too.
 */
export const symbolFolder = (symbol: string): string =>
  symbol.replace(/[^A-Z0-9.=^-]/gi, '_').replace(/^(CON|PRN|AUX|NUL|COM\d|LPT\d)(?=\.|$)/i, '$1_')

// Starts with a letter, digit or ^ (indices): the symbol also names a results folder, so ".." must never pass.
export const SYMBOL_RE = /^[A-Z0-9^][A-Z0-9.\-^=]{0,19}$/
/** Formats of the stored API keys (empty Finnhub key = none). */
export const FINNHUB_KEY_RE = /^[A-Za-z0-9]{0,64}$/
export const ALPACA_KEY_RE = /^[A-Za-z0-9]{10,80}$/

export interface CandleData {
  candles: Candle[]
  /** ISO code as the exchange reports it, e.g. USD, EUR, GBp (pence); '' if unknown */
  currency: string
  /** IANA time zone of the exchange (stocks only), e.g. America/New_York; drives the trading calendar. */
  timezone?: string
  /** Source that answered; older sections are asked from the same one, so bars stay stamped alike. */
  provider?: CandleProvider
  /** Phone only: the source failed, these are the stored candles; the error message says why. */
  stale?: string
}

export type CandleProvider = 'binance' | 'alpaca' | 'yahoo' | 'finnhub'

/** A history section just before `before` (Unix seconds of the oldest loaded bar). */
export interface OlderRequest {
  before: number
  provider?: CandleProvider
}

// shortcut: market is guessed from the quote-currency suffix; add an explicit market field if exotic tickers collide.
const CRYPTO_RE = /^[A-Z0-9]{2,}(USDT|USDC|FDUSD|BTC|ETH|BNB)$/
export const isCrypto = (symbol: string): boolean => CRYPTO_RE.test(symbol)
/** BTCUSDT → USDT */
export const cryptoQuoteAsset = (symbol: string): string => CRYPTO_RE.exec(symbol)?.[1] ?? ''

/** A plain object (not null, not an array): the first check on anything read from a file or another device. */
export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Shortest password for the keys in a backup file (main/backup.ts, and the window's form). */
export const MIN_PASSWORD = 8
