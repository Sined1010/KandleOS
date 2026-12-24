// The watchlist as a text list (Settings → Back up data → Watchlist only): reads TradingView's watchlist files and writes
// the same format. TradingView's symbols are translated by fixed tables only, checked against its symbol pages
// (22.12.2026): what they do not know is refused with a reason, as a wrong stock is worse than a missing one.
import { t } from './i18n.ts'
import { COINS } from './names.ts'
import { folderName, norm } from './sync.ts'
import { alpacaKnows, isCrypto, SYMBOL_RE } from './types.ts'

export const MAX_LIST_BYTES = 1024 * 1024
/** Far above a usual watchlist, so that the own export can be read back; an open folder of this size draws in 0.4 s (measured). */
export const MAX_LIST_VALUES = 2000
/** As long as a folder's name can be typed. */
const MAX_NAME = 40

/** Why an entry is refused: exchange not known, Euronext (does not say which city), a perpetual future, no usable symbol. */
export type Reject = 'exchange' | 'euronext' | 'perpetual' | 'form'
export interface ListSection {
  name: string
  symbols: string[]
}
export interface ParsedList {
  sections: ListSection[]
  rejected: { entry: string; why: Reject }[]
  /** Coins listed for another exchange, whose prices come from Binance here. */
  viaBinance: number
}
export interface PlannedFolder {
  name: string
  isNew: boolean
  /** The symbols that would be new there. */
  add: string[]
  have: number
}
interface ListFolder {
  id: string
  name: string
  symbols: string[]
}

/** Looked up before the exchanges: some indices carry a stock exchange's prefix and would become stocks. */
const WHOLE: Record<string, string> = {
  'SP:SPX': '^GSPC',
  'NASDAQ:NDX': '^NDX',
  'NASDAQ:IXIC': '^IXIC',
  'DJ:DJI': '^DJI',
  'XETR:DAX': '^GDAXI',
  'XETR:MDAX': '^MDAXI',
  'CBOE:VIX': '^VIX',
  'TVC:VIX': '^VIX',
  'TVC:NI225': '^N225',
  'COMEX:GC1!': 'GC=F',
  'COMEX:SI1!': 'SI=F',
  'COMEX:HG1!': 'HG=F',
  'NYMEX:CL1!': 'CL=F',
  'CME_MINI:ES1!': 'ES=F',
  'CME_MINI:NQ1!': 'NQ=F'
}
const US = ['NASDAQ', 'NYSE', 'AMEX', 'BATS', 'CBOE', 'OTC']
/** TradingView's exchange → Yahoo's suffix. */
const SUFFIX = new Map(
  Object.entries({
    XETR: 'DE', FWB: 'F', LSE: 'L', MIL: 'MI', BME: 'MC', SIX: 'SW', VIE: 'VI', TSX: 'TO', TSE: 'T', ASX: 'AX', HKEX: 'HK',
    OMXSTO: 'ST', OMXCOP: 'CO', OSL: 'OL'
  })
)
/** Share classes there: VOLV_B at TradingView, VOLV-B at Yahoo. */
const NORDIC = ['ST', 'CO', 'OL']
const FX = ['FX', 'OANDA', 'FX_IDC']
const CURRENCY = 'EUR|USD|GBP|JPY|CHF|CAD|AUD|NZD|SEK|NOK|DKK|PLN'
const FX_RE = new RegExp(`^(${CURRENCY})(${CURRENCY})$`)
const COIN_EXCHANGES = ['BINANCE', 'COINBASE', 'BITSTAMP', 'KRAKEN', 'CRYPTO', 'BYBIT', 'OKX']

/** A US share class typed by hand may be stored with a dot (BRK.B); search and lists write BRK-B. */
const withDash = (symbol: string): string => (/^[A-Z]{1,5}\.[A-Z]$/.test(symbol) && alpacaKnows(symbol) ? symbol.replace('.', '-') : symbol)
/** The symbols that are not in the folder yet. */
const missing = (f: ListFolder | undefined, symbols: string[]): string[] => {
  const own = new Set(f?.symbols.map(withDash))
  return symbols.filter((s) => !own.has(s))
}

export type Translated = { symbol: string; viaBinance?: true } | { why: Reject }

/** One entry of a list ("XETR:SAP") as a KandleOS symbol ("SAP.DE"), or why not. */
export function fromTv(entry: string): Translated {
  const e = entry.trim().toUpperCase()
  if (Object.hasOwn(WHOLE, e)) return { symbol: WHOLE[e] }
  const no = (why: Reject): Translated => ({ why })
  const checked = (symbol: string): Translated => (SYMBOL_RE.test(symbol) ? { symbol } : no('form'))
  const [exchange, ticker, ...more] = e.split(':')
  // No exchange: a symbol as KandleOS writes it.
  if (ticker === undefined) {
    if (!/[A-Z]/.test(e)) return no('form')
    return checked(withDash(e))
  }
  if (more.length || !ticker) return no('form')
  if (exchange === 'EURONEXT') return no('euronext')
  if (US.includes(exchange)) {
    // An all-letter ticker ending like a coin pair would get a coin's chart.
    return /^[A-Z]{1,5}(\.[A-Z])?$/.test(ticker) && !isCrypto(ticker) ? checked(ticker.replace('.', '-')) : no('form')
  }
  if (FX.includes(exchange)) return FX_RE.test(ticker) ? checked(`${ticker}=X`) : no('form')
  if (COIN_EXCHANGES.includes(exchange)) {
    if (ticker.endsWith('.P')) return no('perpetual')
    if (exchange === 'BINANCE' && isCrypto(ticker)) return checked(ticker)
    const coin = /^([A-Z0-9]+?)USDT?$/.exec(ticker)?.[1]
    if (!coin || !Object.hasOwn(COINS, coin)) return no('form')
    return exchange === 'BINANCE' ? { symbol: `${coin}USDT` } : { symbol: `${coin}USDT`, viaBinance: true }
  }
  const suffix = SUFFIX.get(exchange)
  if (!suffix) return no('exchange')
  if (suffix === 'HK') return /^\d{1,5}$/.test(ticker) ? checked(`${ticker.padStart(4, '0')}.HK`) : no('form')
  // A dot is part of the ticker there (BT.A), and Yahoo writes each its own way.
  const ok = NORDIC.includes(suffix) ? /^[A-Z0-9]+(_[A-Z])?$/ : /^[A-Z0-9]+$/
  return ok.test(ticker) ? checked(`${ticker.replace('_', '-')}.${suffix}`) : no('form')
}

/** The entry for a symbol: with TradingView's exchange where that is clear, else the symbol as it is (AAPL, MC.PA). */
export function toTv(symbol: string): string {
  const [ticker, suffix] = symbol.split('.')
  const exchange = suffix && [...SUFFIX].find(([, x]) => x === suffix)?.[0]
  const entry =
    Object.keys(WHOLE).find((k) => WHOLE[k] === symbol) ??
    (isCrypto(symbol)
      ? `BINANCE:${symbol}`
      : symbol.endsWith('=X')
        ? `FX:${symbol.slice(0, -2)}`
        : exchange
          ? `${exchange}:${suffix === 'HK' ? ticker.replace(/^0+/, '') : NORDIC.includes(suffix) ? ticker.replace('-', '_') : ticker}`
          : symbol.replace(/-([A-Z])$/, '.$1'))
  // Only what comes back as the same symbol (MKC.V alone would be a listing in Toronto).
  const back = fromTv(entry)
  return 'symbol' in back && back.symbol === symbol ? entry : symbol
}

const bare = (text: string) => text.replace(/^\uFEFF/, '').trimStart()

/** Whether a picked file means to be a backup (JSON) rather than a list. */
export const isBackupText = (text: string): boolean => bare(text).startsWith('{')

/** Reads a list: entries split by commas or line ends, "###Name" starts a folder; throws if it is none or too long. */
export function parseList(text: string, fileName: string): ParsedList {
  const entries = bare(text).split(/[,\r\n]+/).map((x) => x.trim()).filter(Boolean)
  const values = entries.filter((x) => !x.startsWith('###')).length
  // A zero byte: a picture or another program's file (the phone's file dialog shows all of them).
  if (!values || text.includes('\0')) throw new Error(t('Die Datei ist weder eine KandleOS-Sicherung noch eine Textliste.'))
  if (values > MAX_LIST_VALUES) throw new Error(t('Die Liste hat mehr als {max} Einträge.', { max: MAX_LIST_VALUES }))
  const clean = (name: string) => name.trim().slice(0, MAX_NAME).trim()
  const fileFolder = clean(fileName.replace(/\.txt$/i, '')) || 'Watchlist'
  const out: ParsedList = { sections: [], rejected: [], viaBinance: 0 }
  let name = fileFolder
  for (const entry of entries) {
    if (entry.startsWith('###')) {
      name = clean(entry.slice(3)) || fileFolder
      continue
    }
    const r = fromTv(entry)
    if ('why' in r) {
      out.rejected.push({ entry, why: r.why })
      continue
    }
    let section = out.sections.find((s) => folderName(s.name) === folderName(name))
    if (!section) out.sections.push((section = { name, symbols: [] }))
    if (section.symbols.includes(r.symbol)) continue
    section.symbols.push(r.symbol)
    if (r.viaBinance) out.viaBinance++
  }
  return out
}

/** A folder's name as a list can carry it: a comma or line end would end the entry. */
const listed = (name: string): string => name.replace(/[,\r\n]/g, ' ')

/** The folder a section goes to: the same name, else one that means the same (Krypto = Crypto, as in the phone sync) or that a list writes so. */
const target = <F extends ListFolder>(folders: F[], name: string): F | undefined =>
  folders.find((f) => norm(f.name) === norm(name)) ?? folders.find((f) => folderName(listed(f.name)) === folderName(name))

/** What an import would do, per folder. */
export function planList(folders: ListFolder[], sections: ListSection[]): PlannedFolder[] {
  return sections.map(({ name, symbols }) => {
    const f = target(folders, name)
    const add = missing(f, symbols)
    return { name: f?.name ?? name, isNew: !f, add, have: symbols.length - add.length }
  })
}

/** The folders with the list's values added at the end; nothing is removed or moved, untouched folders stay the same objects. */
export function applyList<F extends ListFolder>(folders: F[], sections: ListSection[], make: (name: string, symbols: string[]) => F): F[] {
  let out = folders
  for (const { name, symbols } of sections) {
    const f = target(out, name)
    const add = missing(f, symbols)
    if (!f) out = [...out, make(name, add)]
    else if (add.length) out = out.map((x) => (x === f ? { ...f, symbols: [...f.symbols, ...add] } : x))
  }
  return out
}

/** The watchlist as a list. */
export const listText = (folders: ListFolder[]): string =>
  folders
    .filter((f) => f.symbols.length)
    .map((f) => [`###${listed(f.name)}`, ...f.symbols.map(toTv)].join(','))
    .join(',')

/** File name of an export; `day` as YYYY-MM-DD. */
export const listName = (day: string): string => `kandleos-watchlist-${day}.txt`
