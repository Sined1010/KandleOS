import { BINANCE_API, BINANCE_TF, kline } from '../../../shared/binance'
import { timeZoneForSymbol, wall } from '../../../shared/calendar'
import { aggregateMonths } from '../../../shared/candles'
import { t } from '../../../shared/i18n'
import { phaseAt } from '../../../shared/market'
import {
  alpacaKnows,
  cryptoQuoteAsset,
  finnhubSymbol,
  isCrypto,
  stockRoute,
  TF_MONTHS,
  type Candle,
  type CandleData,
  type OlderRequest,
  type Quote,
  type StockSource,
  type Timeframe
} from '../../../shared/types'
import { ipcError } from '../lib/format'
import { pollErrors } from '../lib/pollErrors'
import { createBatch, createTurn, inTurn, pollGroups, YAHOO_MS_PER_VALUE } from '../lib/pollPace'
import { BINANCE_WATCH, socket } from './socket'

const BINANCE_WS = 'wss://stream.binance.com:9443'

/** Months per candle when Binance's monthly candles have to be combined, else undefined. */
function combined(tf: Timeframe): number | undefined {
  const months = TF_MONTHS[tf]
  return months && months > 1 ? months : undefined
}

/** `endTime` is matched against a bar's close (ms), so `open - 1` ends just before that bar; `startTime` against its open. */
async function klines(symbol: string, interval: string, limit: number, endTime?: number, startTime?: number): Promise<Candle[]> {
  const end = (endTime === undefined ? '' : `&endTime=${endTime}`) + (startTime === undefined ? '' : `&startTime=${startTime}`)
  // A reply that stalls (half-open connection after a network change) must not keep the chart loading for good.
  const res = await fetch(`${BINANCE_API}/klines?symbol=${symbol}&interval=${interval}&limit=${limit}${end}`, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(t('Binance: {symbol} nicht gefunden (HTTP {status})', { symbol, status: res.status }))
  return ((await res.json()) as (string | number)[][]).map(kline)
}

/** Last traded price of one Binance symbol (used for the EUR/USD rate). */
export async function binancePrice(symbol: string): Promise<number> {
  const res = await fetch(`${BINANCE_API}/ticker/price?symbol=${symbol}`, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`Binance ${symbol}: HTTP ${res.status}`)
  const price = Number(((await res.json()) as { price?: string }).price)
  if (!Number.isFinite(price) || price <= 0) throw new Error(`Binance ${symbol}: bad price`)
  return price
}

/** Keeps the last charts (src/mobile/candleCache.ts): on the phone in files, on the PC in memory only. */
interface CandleCacheLike {
  put(symbol: string, tf: Timeframe, c: CandleData): Promise<void>
  get(symbol: string, tf: Timeframe): CandleData | null
}
let cache: CandleCacheLike | null = null
export const setCandleCache = (c: CandleCacheLike): void => void (cache = c)
// Candles with pre-market and after-hours bars get a slot of their own (the file name turns '+' into '_').
const slot = (symbol: string, extended: boolean) => (extended ? symbol + '+ext' : symbol)
export const cachedCandles = (symbol: string, tf: Timeframe, extended = false): CandleData | null =>
  cache?.get(slot(symbol, extended), tf) ?? null

export async function loadCandles(
  symbol: string,
  tf: Timeframe,
  finnhubKey: string,
  extended = false,
  older?: OlderRequest,
  standIn = false
): Promise<CandleData> {
  if (!cache || older) return fetchCandles(symbol, tf, finnhubKey, extended, older, undefined, standIn)
  try {
    const data = await fetchCandles(symbol, tf, finnhubKey, extended, undefined, undefined, standIn)
    cache.put(slot(symbol, extended), tf, data).catch(() => {})
    return data
  } catch (e) {
    // Offline or source error: the last stored candles rather than an empty chart, marked with the reason.
    const kept = cachedCandles(symbol, tf, extended)
    if (kept) return { ...kept, stale: (e as Error).message || 'offline' }
    throw e
  }
}

/**
 * Straight from the source, without the stored copies (the alarm checks: they have no use for a stale copy).
 * `standIn`: Yahoo may send a stock's candles while Alpaca is down (`provider` tells); off unless asked for.
 */
export async function fetchCandles(
  symbol: string,
  tf: Timeframe,
  finnhubKey: string,
  extended = false,
  older?: OlderRequest,
  from?: number,
  standIn = false
): Promise<CandleData> {
  if (!isCrypto(symbol)) return window.api.stockCandles(symbol, tf, finnhubKey, extended, older, standIn)
  // Sections before a time come from the bar size itself; month-based charts load all history at once. The alarm
  // catch-up reads on from its last check (`from`): the newest 1000 bars alone leave a gap after a few days away.
  const candles = await klines(symbol, BINANCE_TF[tf], 1000, older && older.before * 1000 - 1, from && from * 1000)
  const months = combined(tf)
  return {
    candles: months ? aggregateMonths(candles, months) : candles,
    currency: cryptoQuoteAsset(symbol),
    provider: 'binance'
  }
}

/** Live bars for a crypto chart; `onReconnect` after a drop, when the stream may have missed bars. */
export function watchCandles(symbol: string, tf: Timeframe, onBar: (c: Candle) => void, onReconnect?: () => void): () => void {
  const url = `${BINANCE_WS}/ws/${symbol.toLowerCase()}@kline_${BINANCE_TF[tf]}`
  const toBar = (k: any): Candle => ({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v })
  const months = combined(tf)
  if (!months) return socket(url, ({ k }) => onBar(toBar(k)), (_ws, again) => again && onReconnect?.(), undefined, BINANCE_WATCH)
  // The stream only updates the running month; the period's earlier months come from one REST call.
  // Until they are in, nothing is sent: a period built from the current month alone would be wrong.
  const bars = new Map<number, Candle>()
  let seeded = false
  const send = () => {
    if (!seeded) return
    const period = aggregateMonths([...bars.values()].sort((a, b) => a.time - b.time), months)
    onBar(period[period.length - 1])
  }
  const seed = () =>
    klines(symbol, '1M', 12)
      .then((list) => {
        // A month the stream already delivered is newer than the REST copy.
        for (const c of list) if (!bars.has(c.time)) bars.set(c.time, c)
        seeded = true
        send()
      })
      // Tried again when the stream opens again; until then the period gets no live bar.
      .catch(() => {})
  void seed()
  return socket(
    url,
    ({ k }) => {
      const bar = toBar(k)
      bars.set(bar.time, bar)
      send()
    },
    (_ws, again) => {
      if (!seeded) void seed()
      if (again) onReconnect?.()
    },
    undefined,
    BINANCE_WATCH
  )
}

export interface FeedStatus {
  state: 'off' | 'checking' | 'connecting' | 'live' | 'error'
  detail?: string
  /** unix seconds of the last Finnhub trade received */
  lastTrade?: number
}

/** Kept over changes of the watchlist, as a value of a long Yahoo list may wait minutes for its next turn. */
let pollInTurn = createTurn()
/** Latest polled quote per stock: the previous close for live changes, the regular price for extended hours. */
let polled: Record<string, Quote> = {}
/** Time of the latest Finnhub trade per stock: a slower poll must not put an older price over it. */
let traded: Record<string, number> = {}
let polledFrom = ''
/** When each stock was last asked for (ms), a failed one not: a changed list asks Yahoo only for what is due. */
let askedAt = new Map<string, number>()
/** The running watch asks these again: a poll of the one before failed, and it had counted on the answer. */
let askAgain: (list: string[]) => void = () => {}
/** Outside the session a quote's own time is that of the regular price. */
const shownTime = (q: Quote): number => Math.max(q.time, q.ext?.time ?? 0)
let away = false
/** Counts leaving and returning: a poll under way meanwhile may fail only later. */
let trips = 0
/** Per list of values: asks again for what failed in the background. */
const missed = new Map<string, () => void>()
/**
 * The phone app goes to the background (true) or comes back. Android cuts the network there or freezes the app with a
 * request under way, so a poll that fails meanwhile says nothing about the source: it is asked again on return.
 */
export function feedAway(on: boolean): void {
  away = on
  trips++
  if (on) return
  const again = [...missed.values()]
  missed.clear()
  for (const ask of again) ask()
}
/** Coins per connection: they all stand in its address (500 measured, 8,000 characters). */
const COINS_PER_SOCKET = 500

/**
 * Live quotes: Binance ticker for crypto; for stocks polling of the chosen source via IPC (Alpaca every 5 s,
 * its free real-time IEX prices; Yahoo every 15 s, slower for long lists: lib/pollPace.ts), plus Finnhub trades
 * with a valid key.
 * `onStatus` reports the Finnhub connection, `onStockError` why the stock source sent nothing, for the status badge;
 * `onStandIn` why Yahoo stands in for Alpaca (null: it does not), `onGone` a value whose price has no source any more.
 */
export function watchQuotes(
  symbols: string[],
  /** The ones to ask for first: the open chart, the alarms. Read anew for each portion of a long list. */
  first: () => string[],
  finnhubKey: string,
  source: StockSource | null,
  yahooExtra: boolean,
  onQuotes: (quotes: Record<string, Quote>) => void,
  onStatus: (s: FeedStatus) => void,
  onStockError: (e: string | null) => void,
  onStandIn: (reason: string | null) => void,
  onGone: (symbol: string) => void
): () => void {
  // They lead the list for every source: standing in for Alpaca, Yahoo starts with a few, and Finnhub's free stream may end early.
  const known = new Set(symbols)
  symbols = [...new Set([...first().filter((s) => known.has(s)), ...symbols])]
  const crypto = symbols.filter(isCrypto)
  // Without a stock source there are no stock prices; Finnhub trades need a polled quote to build on.
  const stocks = source === 'alpaca' || source === 'yahoo' ? symbols.filter((s) => !isCrypto(s)) : []
  if (!stocks.length) finnhubKey = ''
  // A long Yahoo list runs in one turn of its own, whatever Finnhub does; the rest is polled as groups below.
  const yahoo = stocks.filter((s) => stockRoute(source, yahooExtra, s) === 'yahoo')
  const turn = inTurn(yahoo) ? yahoo : []
  const polledStocks = turn.length ? stocks.filter((s) => stockRoute(source, yahooExtra, s) !== 'yahoo') : stocks
  // No value of Alpaca's left to poll: nobody would take the notice off.
  if (!stocks.some((s) => stockRoute(source, yahooExtra, s) === 'alpaca')) onStandIn(null)
  const cleanups: (() => void)[] = []
  let active = true

  let error: string | null | undefined // undefined = key check still running
  let wsOpen = false
  let lastTrade: number | undefined
  let lastReport = 0
  const report = () => {
    if (!active) return
    lastReport = Date.now()
    if (!finnhubKey) onStatus({ state: 'off' })
    else if (error === undefined) onStatus({ state: 'checking' })
    else if (error) onStatus({ state: 'error', detail: error })
    else onStatus(wsOpen || !stocks.length ? { state: 'live', lastTrade } : { state: 'connecting' })
  }
  report()

  // Each coin sends a price a second, and each store draws the list: 500 coins one by one kept the window busy for good.
  const pace = Math.max(500, crypto.length)
  const onCoin = createBatch<Quote>(onQuotes, pace, pace)
  for (let i = 0; i < crypto.length; i += COINS_PER_SOCKET) {
    const streams = crypto.slice(i, i + COINS_PER_SOCKET).map((s) => `${s.toLowerCase()}@ticker`).join('/')
    cleanups.push(
      socket(
        `${BINANCE_WS}/stream?streams=${streams}`,
        ({ data: d }) => onCoin(d.s, { price: +d.c, changePct: +d.P, time: d.E / 1000 }),
        undefined,
        undefined,
        BINANCE_WATCH
      )
    )
  }

  const from = `${source} ${yahooExtra} ${finnhubKey}`
  // The prices of the old source are gone (wire.ts), so every value is new again.
  if (from !== polledFrom) {
    polled = {}
    traded = {}
    askedAt = new Map()
    pollInTurn = createTurn()
  }
  polledFrom = from
  const stockError = pollErrors()
  let groups = 0
  /** Resolves to the values the source refused. */
  const poll = (list = polledStocks, group = 0): Promise<string[]> => {
    const trip = trips
    for (const s of list) askedAt.set(s, Date.now())
    const failed = (refused: string[]) => {
      refused.forEach((s) => askedAt.delete(s))
      if (!active && from === polledFrom) askAgain(refused)
      return refused
    }
    const reportError = (e: string | null) => {
      if (e && away) return void missed.set(list.join(), () => void poll(list, group))
      if (e && trip !== trips) return void poll(list, group)
      missed.delete(list.join())
      onStockError(stockError.report(group, e))
    }
    return window.api
      .stockQuotes(list)
      .then(({ quotes, error: sourceError, standIn, gone, refused }) => {
        // After a change of the list only the prices still count, after one of the source nothing.
        if (from !== polledFrom) return []
        if (active) {
          reportError(sourceError)
          // Undefined: a group without values of Alpaca's, which knows nothing about it.
          if (standIn !== undefined) onStandIn(standIn)
        }
        for (const s of gone ?? []) {
          delete polled[s]
          if (!traded[s]) onGone(s)
        }
        const fresh: Record<string, Quote> = {}
        for (const [s, q] of Object.entries(quotes)) {
          // The new list's own poll may have been faster.
          if (!active && polled[s] && shownTime(polled[s]) > shownTime(q)) continue
          polled[s] = q
          if (!(traded[s] > shownTime(q))) fresh[s] = q
        }
        onQuotes(fresh)
        return failed(sourceError ? list : (refused ?? []))
      })
      .catch((e) => {
        if (active) reportError(ipcError(e))
        return failed(list)
      })
  }
  const again = (list: string[]) => {
    const mine = list.filter((s) => polledStocks.includes(s))
    if (mine.length) void poll(mine)
  }
  askAgain = again
  /** How long ago a stock was asked for; Infinity: never, or the clock was set back. */
  const age = (s: string) => {
    const ms = Date.now() - (askedAt.get(s) ?? -Infinity)
    return ms >= 0 ? ms : Infinity
  }
  // Yahoo is asked once per value (lib/pollPace.ts); Alpaca answers for all in one request.
  const due = (list: string[]) => {
    const pace = Math.max(15_000, yahoo.length * YAHOO_MS_PER_VALUE)
    return list.filter((s) => stockRoute(source, yahooExtra, s) !== 'yahoo' || age(s) >= pace)
  }
  const startPolling = (list = polledStocks, ms = source === 'alpaca' ? 5_000 : 15_000) => {
    for (const g of pollGroups(list, ms, source, yahooExtra)) {
      const group = ++groups
      stockError.start(group)
      // The slow group once right away: until each group has answered, the first poll's error stays (pollErrors), and
      // a minute is long for it. The fast ones answer within seconds; asking them now would ask every stock twice.
      // By the pace asked for: a Yahoo group slowed for its length would ask every value twice at the start.
      const now = ms > 15_000 ? due(g.list) : []
      if (now.length) poll(now, group)
      // Due when its oldest value is: a list that keeps changing must not put the others off.
      const waited = Math.max(0, ...g.list.map(age).filter(Number.isFinite))
      let id = setTimeout(function again() {
        poll(g.list, group)
        id = setTimeout(again, g.ms)
      }, Math.max(0, g.ms - waited))
      cleanups.push(() => clearTimeout(id))
    }
  }
  let fellBack = false
  // US listings only: Finnhub answers e.g. WEED.TO with "Invalid symbol", which would mark the feed as failed.
  const streamed = stocks.filter(alpacaKnows)
  const openFinnhub = () =>
    cleanups.push(
      socket(
        `wss://ws.finnhub.io?token=${encodeURIComponent(finnhubKey)}`,
        (msg) => {
          if (msg.type === 'error') {
            error = msg.msg ?? t('Finnhub-Fehler')
            // E.g. too many symbols for the free plan: the US stocks go back to normal polling.
            if (!fellBack) {
              fellBack = true
              startPolling(polledStocks.filter(alpacaKnows))
            }
            return report()
          }
          if (msg.type !== 'trade') return
          // One message can carry hundreds of trades; only the latest per symbol matters.
          const latest: Record<string, { p: number; t: number }> = {}
          for (const t of msg.data) latest[t.s] = t
          const fresh: Record<string, Quote> = {}
          for (const s of streamed) {
            const t = latest[finnhubSymbol(s)]
            const base = polled[s]
            if (!t || !base?.prevClose) continue
            const time = t.t / 1000
            traded[s] = time
            // Trades outside the regular session update the extra pre-/after-market price, not the regular one.
            const phase = phaseAt(s, base.timezone ?? timeZoneForSymbol(s), time)
            if (phase === 'pre' || phase === 'post')
              fresh[s] = { ...base, ext: { phase, price: t.p, changePct: (t.p / base.price - 1) * 100, time } }
            else if (phase === 'open' || phase === null) {
              // Polled before this day's open, the quote still shows the last close as its price.
              const zone = base.timezone ?? timeZoneForSymbol(s) ?? 'UTC'
              const prevClose = wall(time, zone).date > wall(base.time, zone).date ? base.price : base.prevClose
              fresh[s] = { price: t.p, changePct: (t.p / prevClose - 1) * 100, time, prevClose }
            }
          }
          onQuotes(fresh)
          lastTrade = Date.now() / 1000
          if (Date.now() - lastReport > 5000) report()
        },
        (ws) => {
          streamed.forEach((s) => ws.send(JSON.stringify({ type: 'subscribe', symbol: finnhubSymbol(s) })))
          wsOpen = true
          report()
        },
        () => {
          wsOpen = false
          report()
        }
      )
    )

  const now = due(polledStocks)
  if (now.length) poll(now)
  if (turn.length) {
    const group = ++groups
    stockError.start(group)
    cleanups.push(pollInTurn(turn, () => first().filter((s) => turn.includes(s)), (portion) => poll(portion, group)))
  }
  if (!finnhubKey) {
    if (stocks.length) startPolling()
  } else {
    window.api
      .finnhubCheck(finnhubKey)
      .catch(() => t('Finnhub nicht erreichbar'))
      .then((err) => {
        if (!active) return
        error = err
        report()
        if (!stocks.length) return
        // An invalid key would only make the socket reconnect forever; fall back to polling.
        if (err) startPolling()
        else {
          openFinnhub()
          // Finnhub's free stream has US listings only; other exchanges, indices and commodities keep being polled.
          startPolling(polledStocks.filter((s) => !alpacaKnows(s)))
          // The trades build on the polled quote: a slow poll keeps its previous close current (the app left open
          // overnight) and covers stocks without trades and a dropped stream.
          startPolling(polledStocks.filter(alpacaKnows), 60_000)
        }
      })
  }

  return () => {
    active = false
    if (askAgain === again) askAgain = () => {}
    missed.clear()
    cleanups.forEach((c) => c())
  }
}
