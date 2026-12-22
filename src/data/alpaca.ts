import { http } from './http.ts'
import { aggregate } from '../shared/candles.ts'
import { firstWhole, sectionWindow } from '../shared/history.ts'
import type { Gap } from '../shared/analysis/asof.ts'
import { t } from '../shared/i18n.ts'
import { phaseAt, sessionOpen } from '../shared/market.ts'
import { cleanName } from '../shared/names.ts'
import {
  ALPACA_KEY_RE,
  alpacaKnows,
  TF_SECONDS,
  type Candle,
  type CandleData,
  type Quote,
  type SearchResult,
  type Timeframe
} from '../shared/types.ts'

// Alpaca's market data API with the user's own free key: US stocks and ETFs. The free plan serves all US
// exchanges (SIP) up to 15 minutes ago and real-time data from the IEX exchange only.
const DATA = 'https://data.alpaca.markets/v2'
const ZONE = 'America/New_York'

// Where the key pair is kept is up to the host: encrypted files in Electron's main process (main/keys.ts),
// the Android keystore on the phone. The window only learns whether keys are set.
export type AlpacaKeys = { id: string; secret: string }
type Keys = AlpacaKeys
let load: () => Keys | null = () => null
let store: (k: Keys | null) => Promise<void> = async () => {}
let cached: Keys | null | undefined

export function useAlpacaKeyStore(get: () => Keys | null, save: (k: Keys | null) => Promise<void>): void {
  load = get
  store = save
  cached = undefined
}

function keys(): Keys | null {
  if (cached === undefined) cached = load()
  return cached
}

export const alpacaHasKeys = (): boolean => !!keys()

/** Stores (or with null removes) a key pair without checking it with Alpaca. */
export async function saveAlpacaKeys(k: Keys | null): Promise<void> {
  await store(k)
  cached = k
}

/** Alpaca failing, not refusing: no answer, too many requests, or its server's error (the number, HTTP 5xx). */
export type OutageKind = 'down' | 'limit' | number
const outages = new WeakMap<object, OutageKind | 'unknown'>()
const marked = (e: Error, kind: OutageKind | 'unknown'): Error => (outages.set(e, kind), e)

/**
 * What an error from Alpaca says about it: the outage, null when it did answer (or no key is set), 'unknown' when that
 * cannot be told: Android reads an error answer without a body as FileNotFoundException and drops its status (http.ts).
 */
export const outageOf = (e: unknown): OutageKind | 'unknown' | null => (e instanceof Object ? outages.get(e) : undefined) ?? null

/** The outage in a few words; the raw error may be English, or blame the user's own connection. */
export const outageText = (k: OutageKind): string =>
  k === 'down' ? t('Alpaca nicht erreichbar') : k === 'limit' ? t('Alpaca: Anfragelimit erreicht') : t('Störung bei Alpaca, Fehler {status}', { status: k })

const unanswered = (e: unknown): boolean => ['TimeoutError', 'TypeError', 'AbortError'].includes((e as Error)?.name)

/**
 * A request without a usable answer, in plain words; the raw error stays in `cause`. The phone names being offline
 * itself (netError): that is not Alpaca's doing.
 */
const failed = (e: Error, kind: 'down' | 'unknown'): Error => {
  const text = kind === 'unknown' ? t('Alpaca hat mit einem Fehler geantwortet') : e.message === t('Keine Internetverbindung') ? e.message : outageText(kind)
  return marked(new Error(text, { cause: e }), kind)
}

async function request(url: string, k: Keys | null = keys()): Promise<any> {
  if (!k) throw new Error(t('Kein Alpaca-Key hinterlegt. In den Einstellungen eintragen.'))
  const res = await http(url, {
    headers: { 'APCA-API-KEY-ID': k.id, 'APCA-API-SECRET-KEY': k.secret },
    // Redirects keep custom headers: never follow one with the keys (the 3xx fails below).
    redirect: 'manual',
    timeoutMs: 15_000
  }).catch((e: Error) => {
    throw failed(e, unanswered(e) ? 'down' : 'unknown')
  })
  if (res.status === 401 || res.status === 403) throw new Error(t('Alpaca: API-Key ungültig'))
  if (res.status === 429) throw marked(new Error(t('Alpaca: Anfragelimit erreicht, gleich erneut versuchen')), 'limit')
  if (res.status >= 500) throw marked(new Error(outageText(res.status)), res.status)
  // Its reason stays in `cause`: a refused symbol is named there (snapshots).
  if (!res.ok) throw new Error(`Alpaca HTTP ${res.status}`, { cause: (await res.json().catch(() => null))?.message })
  return res.json().catch((e: Error) => {
    // The connection broke while reading; text that is no JSON is an answer.
    throw unanswered(e) ? failed(e, 'down') : new Error(t('Alpaca hat mit einem Fehler geantwortet'), { cause: e })
  })
}

/** Checks and saves the key pair (empty values remove it). Returns null if it works, else the reason. */
export async function setAlpacaKeys(idArg: unknown, secretArg: unknown): Promise<string | null> {
  const id = typeof idArg === 'string' ? idArg.trim() : ''
  const secret = typeof secretArg === 'string' ? secretArg.trim() : ''
  if (!id && !secret) {
    await saveAlpacaKeys(null)
    return null
  }
  if (!ALPACA_KEY_RE.test(id) || !ALPACA_KEY_RE.test(secret)) return t('Ungültiges Key-Format')
  try {
    await request(`${DATA}/stocks/snapshots?symbols=AAPL&feed=iex`, { id, secret })
  } catch (e) {
    return (e as Error).message
  }
  await saveAlpacaKeys({ id, secret })
  return null
}

/** Alpaca writes share classes with a dot (BRK.B), Yahoo with a dash (BRK-B). */
const ticker = (symbol: string) => symbol.replace('-', '.')


function notListed(symbol: string): Error {
  return new Error(
    t('{symbol} gibt es bei Alpaca nicht: Alpaca liefert nur US-Aktien und ETFs. Indizes, Rohstoffe und ausländische Börsen lassen sich in den Einstellungen über Yahoo Finance ergänzen.', { symbol })
  )
}

const TIMEFRAME: Record<Timeframe, string> = {
  '1m': '1Min',
  '5m': '5Min',
  '15m': '15Min',
  '30m': '30Min',
  '1h': '1Hour',
  '2h': '2Hour',
  '4h': '4Hour',
  '1D': '1Day',
  '1W': '1Week',
  '1M': '1Month',
  '3M': '3Month',
  '6M': '6Month',
  '12M': '12Month'
}
// Days of history per candle size, about as much as the other sources deliver.
const DAYS: Record<Timeframe, number> = {
  '1m': 5,
  '5m': 30,
  '15m': 60,
  '30m': 120,
  '1h': 180,
  '2h': 365,
  '4h': 365,
  '1D': 1825,
  '1W': 3650,
  '1M': 18250,
  '3M': 18250,
  '6M': 18250,
  '12M': 18250
}

const toCandle = (b: any): Candle => ({ time: Date.parse(b.t) / 1000, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })

async function bars(
  symbol: string,
  timeframe: string,
  start: Date,
  feed: 'sip' | 'iex',
  end?: Date,
  adjustment: 'split' | 'raw' = 'split'
): Promise<Candle[]> {
  const out: Candle[] = []
  let page: string | undefined
  // Pages of up to 10,000 bars, newest first: Alpaca may send smaller pages, and if the pages run out, only the
  // oldest history is missing (oldest first, the chart ended months ago and jumped to today's IEX bars).
  for (let i = 0; i < 5; i++) {
    const d = await request(
      `${DATA}/stocks/bars?symbols=${encodeURIComponent(symbol)}&timeframe=${timeframe}&start=${start.toISOString()}` +
        (end ? `&end=${end.toISOString()}` : '') +
        `&limit=10000&sort=desc&adjustment=${adjustment}&feed=${feed}` +
        (page ? `&page_token=${encodeURIComponent(page)}` : '')
    )
    out.push(...(d.bars?.[symbol] ?? []).map(toCandle))
    page = d.next_page_token ?? undefined
    if (!page) break
  }
  return out.reverse()
}

/**
 * Candles from Alpaca. The free plan's full-market (SIP) data ends 15 minutes ago; for intraday charts the
 * last minutes come from IEX, the one exchange it serves in real time, and live quotes continue from there.
 */
export async function alpacaCandles(symbol: string, tf: Timeframe, extended: boolean, before?: number): Promise<CandleData> {
  if (!alpacaKnows(symbol)) throw notListed(symbol)
  const s = ticker(symbol)
  const intraday = TF_SECONDS[tf] < 86400
  const [from] = sectionWindow(DAYS[tf], before, Math.floor(Date.now() / 1000))!
  // Alpaca's hourly bars start on the clock hour and so mix the pre-market into the 9:00 bar. Without
  // extended hours, hours are built from half hours that start with the session at 9:30.
  const hourly = intraday && !extended && TF_SECONDS[tf] >= 3600
  const timeframe = hourly ? '30Min' : TIMEFRAME[tf]
  // Built bars start on their own edge, so the oldest one is whole; bars left of it are dropped below.
  const first = hourly ? (tf === '1h' ? firstWhole(from, 3600, 1800) : firstWhole(from, TF_SECONDS[tf])) : from
  // A section reaches through the bar at `before` (see prependOlder), built hours half an hour further:
  // the hour starting at :30 needs the half hour after its bucket's edge too.
  const end = before === undefined ? undefined : new Date((before + TF_SECONDS[tf] + (hourly ? 1800 : 0)) * 1000 - 1000)
  // The IEX tail is asked for at the same time: it starts early enough to cover the full-market bar that ends
  // 15 minutes ago (plus slack), and the merge below ignores what it already has.
  const step = hourly ? 1800 : TF_SECONDS[tf]
  const tail =
    before === undefined && intraday
      ? bars(s, timeframe, new Date(Date.now() - (30 * 60 + step) * 1000), 'iex').catch(() => [] as Candle[])
      : null
  let candles = await bars(s, timeframe, new Date(first * 1000), 'sip', end)
  if (before !== undefined) {
    if (!extended && intraday) candles = candles.filter((c) => phaseAt(symbol, ZONE, c.time) === 'open')
    if (hourly) candles = build(candles, tf)
    return { candles: candles.filter((c) => c.time >= first && c.time <= before), currency: 'USD', timezone: ZONE, provider: 'alpaca' }
  }
  if (tail) {
    for (const c of await tail) {
      const prev = candles[candles.length - 1]
      if (!prev || c.time > prev.time) candles.push(c)
      // The full-market bar stops 15 minutes ago; IEX trades carry it on to now.
      else if (c.time === prev.time)
        Object.assign(prev, { high: Math.max(prev.high, c.high), low: Math.min(prev.low, c.low), close: c.close })
    }
    if (!extended) candles = candles.filter((c) => phaseAt(symbol, ZONE, c.time) === 'open')
  }
  if (!candles.length) throw new Error(t('Keine Kursdaten für {symbol}', { symbol }))
  if (hourly) candles = build(candles, tf).filter((c) => c.time >= first)
  return { candles, currency: 'USD', timezone: ZONE, provider: 'alpaca' }
}

/** Hours from 9:30 (a half-hour offset from the clock), then 2h/4h from those like the other sources. */
function build(halfHours: Candle[], tf: Timeframe): Candle[] {
  const hours = aggregate(halfHours, 3600, 1800)
  // 2h/4h on New York's clock from 9:30, like the other sources (stocks.ts finish).
  return tf === '1h' ? hours : aggregate(hours, TF_SECONDS[tf], (sessionOpen(ZONE) ?? 0) % TF_SECONDS[tf], ZONE)
}

const dayOf = (t: number) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(t * 1000))

/** Tickers Alpaca refused in this session (a typo, a value it never had). */
const refused = new Set<string>()
const RETRIES = 5
/** Tickers per request: they all stand in its address. */
const PER_REQUEST = 500

/** Snapshots by Alpaca's ticker; fails only if every request did. */
async function snapshots(tickers: string[]): Promise<any> {
  const parts: Promise<any>[] = []
  for (let i = 0; i < tickers.length; i += PER_REQUEST) parts.push(snapshotsOf(tickers.slice(i, i + PER_REQUEST)))
  const got = await Promise.allSettled(parts)
  if (got.every((r) => r.status === 'rejected')) return parts[0]
  return Object.assign({}, ...got.map((r) => (r.status === 'fulfilled' ? r.value : console.warn((r.reason as Error).message))))
}

/**
 * One ticker Alpaca does not accept refuses the whole request (HTTP 400, by design), and it names only the first. That
 * one is left out from then on and the rest asked again: first what is on its asset list, so that many bad ones (an
 * imported list) do not hold up the good ones; the others go on with the next poll if there are too many.
 */
async function snapshotsOf(tickers: string[], retries = RETRIES, sorted = false): Promise<any> {
  const ask = tickers.filter((x) => !refused.has(x))
  if (!ask.length) return {}
  try {
    return await request(`${DATA}/stocks/snapshots?symbols=${ask.map(encodeURIComponent).join(',')}&feed=iex`)
  } catch (e) {
    const bad = /invalid symbol: ([A-Z0-9.^=-]+)/.exec(String((e as Error).cause))?.[1]
    if (!bad || !ask.includes(bad)) throw e
    refused.add(bad)
    if (!retries) throw e
    const listed = sorted ? null : await assetList().then((l) => new Set(l.map((x) => x.symbol)), () => null)
    if (!listed) return snapshotsOf(ask, retries - 1, true)
    const good = await snapshotsOf(ask.filter((x) => listed.has(x)), retries - 1, true)
    const rest = await snapshotsOf(ask.filter((x) => !listed.has(x)), retries - 1, true).catch((err) => {
      if (/invalid symbol/.test(String((err as Error).cause))) return {}
      throw err
    })
    return { ...good, ...rest }
  }
}

/** Latest prices from IEX (real time on the free plan) with the change against the previous close. */
export async function alpacaQuotes(symbols: string[]): Promise<Record<string, Quote>> {
  const listed = symbols.filter(alpacaKnows)
  if (!listed.length) return {}
  const d = await snapshots(listed.map(ticker))
  const out: Record<string, Quote> = {}
  for (const symbol of listed) {
    const snap = d[ticker(symbol)]
    const trade = snap?.latestTrade
    if (!trade?.p) continue
    const time = Date.parse(trade.t) / 1000
    const daily = snap.dailyBar
    const prevDaily = snap.prevDailyBar
    const phase = phaseAt(symbol, ZONE, time)
    if ((phase === 'pre' || phase === 'post') && daily?.c) {
      // Outside the session the regular price is the day bar's close; the trade is the extra price.
      const prev = prevDaily?.c ?? daily.c
      out[symbol] = {
        price: daily.c,
        changePct: (daily.c / prev - 1) * 100,
        time: Date.parse(daily.t) / 1000,
        prevClose: prev,
        timezone: ZONE,
        ext: { phase, price: trade.p, changePct: (trade.p / daily.c - 1) * 100, time }
      }
      continue
    }
    // During the session the day bar is today's, so the previous close is the bar before it.
    const today = daily && dayOf(Date.parse(daily.t) / 1000) === dayOf(time)
    const prev = (today ? prevDaily?.c : daily?.c) ?? trade.p
    out[symbol] = { price: trade.p, changePct: (trade.p / prev - 1) * 100, time, prevClose: prev, timezone: ZONE }
  }
  return out
}

// The asset list (about 12,000 US stocks and ETFs) is loaded once per session for search and names.
type Asset = { symbol: string; name: string; exchange: string; cusip?: string; etf: boolean }
// shortcut: Alpaca's asset list does not say which entries are ETFs, so the fund's name tells; a name without these
// words shows as a stock. Upgrade if Alpaca adds an asset type.
const ETF_NAME = /\b(ETF|ETN|Fund|iShares|SPDR|ProShares|Direxion|Vanguard)\b|Invesco QQQ/i
let assets: Promise<Asset[]> | null = null

function assetList(): Promise<Asset[]> {
  // Keys of live and paper accounts each work only on their own trading endpoint.
  assets ??= request('https://api.alpaca.markets/v2/assets?status=active&asset_class=us_equity')
    .catch(() => request('https://paper-api.alpaca.markets/v2/assets?status=active&asset_class=us_equity'))
    .then((list: any[]) =>
      list.map((a) => ({
        symbol: String(a.symbol),
        name: cleanName(String(a.name ?? ''), false),
        exchange: String(a.exchange ?? ''),
        cusip: typeof a.cusip === 'string' ? a.cusip : undefined,
        etf: ETF_NAME.test(String(a.name ?? ''))
      }))
    )
    .catch((e) => {
      assets = null
      throw e
    })
  return assets
}

/** US stocks and ETFs whose symbol or name matches the query; exact symbol first, then symbol prefixes. */
export async function alpacaSearch(query: string): Promise<SearchResult[]> {
  const q = query.trim().toUpperCase()
  const list = await assetList()
  const rank = (a: { symbol: string; name: string }) =>
    a.symbol === q ? 0 : a.symbol.startsWith(q) ? 1 : a.name.toUpperCase().startsWith(q) ? 2 : 3
  return list
    .filter((a) => a.symbol.startsWith(q) || a.name.toUpperCase().includes(q))
    .sort((a, b) => rank(a) - rank(b) || a.symbol.length - b.symbol.length)
    .slice(0, 10)
    .map((a) => ({ symbol: a.symbol.replace('.', '-'), name: a.name, exchange: a.exchange, kind: a.etf ? ('etf' as const) : ('stock' as const) }))
}

/** Loads the asset list ahead of the first search. */
export const warmAlpaca = (): void => void assetList().catch(() => {})

/** Product of all splits after `day` (YYYY-MM-DD): the raw close over the split-adjusted close of the last bar up to that day. */
export async function alpacaSplitFactor(symbol: string, day: string): Promise<number | Gap> {
  const what = t('Splits')
  try {
    if (!alpacaKnows(symbol)) throw notListed(symbol)
    const end = new Date(`${day}T23:59:59Z`)
    const start = new Date(end.getTime() - 8 * 86400_000)
    const [raw, adj] = await Promise.all(
      (['raw', 'split'] as const).map((a) => bars(ticker(symbol), '1Day', start, 'sip', end, a))
    )
    const r = raw[raw.length - 1]
    const a = adj[adj.length - 1]
    if (!r || !a || r.time !== a.time || !(r.close > 0) || !(a.close > 0)) return { what, reason: t('Splits nicht bekannt') }
    return Math.round((r.close / a.close) * 1e4) / 1e4
  } catch {
    // The raw error is untranslated and may carry a status code or a local path.
    return { what, reason: t('Quelle hat nicht geantwortet') }
  }
}

/** The asset entry (name, CUSIP) of a US stock or ETF. */
export async function alpacaAsset(symbol: string): Promise<Asset | undefined> {
  if (!alpacaKnows(symbol)) return undefined
  const s = ticker(symbol)
  return (await assetList()).find((a) => a.symbol === s)
}
