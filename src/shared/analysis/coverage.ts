// What an analysis can get before it starts (design 2026-12-10, "Abdeckung"): per value and kind of data full,
// partial or none, with the reason. Nothing is left out silently.
import { t } from '../i18n.ts'
import { alpacaKnows, cryptoQuoteAsset, isCrypto, stockRoute, type StockSource } from '../types.ts'
import { rateCurrency } from './rateCurrency.ts'

export type MethodId = 'technical' | 'risk' | 'compare' | 'watchlist' | 'scenarios' | 'rating' | 'thesis' | 'balance' | 'valuation' | 'profile' | 'peers' | 'quarter' | 'filing'
export type CoverageRow = { part: 'candles' | 'benchmark' | 'events' | 'riskFree' | 'forecast' | 'company' | 'peers' | 'description'; symbol?: string; state: 'full' | 'partial' | 'none'; reason?: string; /** What the user can do about it here. */ fix?: 'finnhub' | 'model' }
export type SourceChoice = { source: StockSource | null; yahooExtra: boolean }

export const GERMAN = /\.(DE|F)$/

/** The index a value is measured against: SPY for US listings, the DAX for German ones, Bitcoin for other coins. */
export function benchmarkFor(symbol: string): string | null {
  if (isCrypto(symbol)) {
    const quote = cryptoQuoteAsset(symbol)
    return symbol.startsWith('BTC') || quote === 'BTC' ? null : 'BTC' + quote
  }
  if (GERMAN.test(symbol)) return '^GDAXI'
  if (alpacaKnows(symbol)) return symbol === 'SPY' ? null : 'SPY'
  return null
}

/** The one index of a whole list, or why there is none. A value that is itself the index (SPY, BTCUSDT) counts as having it. */
export function commonBenchmark(symbols: string[]): { symbol: string } | { reason: string } {
  const b = symbols.map((s) => benchmarkFor(s) ?? (s === 'SPY' || (isCrypto(s) && s === 'BTC' + cryptoQuoteAsset(s)) ? s : null))
  if (b[0] && b.every((x) => x === b[0])) return { symbol: b[0] }
  return { reason: new Set(b.filter(Boolean)).size > 1 ? t('Die Werte gehören zu verschiedenen Märkten') : t('Kein Vergleichsindex für diesen Markt') }
}

/** A home listing (SAP.DE, 2330.TW) that Alpaca does not carry: its SEC filing is found by ISIN. */
export const secHome = (symbol: string): boolean => !isCrypto(symbol) && !/[\^=]/.test(symbol) && /^[A-Z0-9-]+\.[A-Z]{1,2}$/.test(symbol) && !alpacaKnows(symbol)

/** Whether the SEC may have company data: US listings or home listings (whether the firm files is known only after the fetch). */
export const secEligible = (symbol: string): boolean => !isCrypto(symbol) && (alpacaKnows(symbol) || secHome(symbol))

/** Whether the chosen price source has a value: stockRoute names Alpaca even for listings Alpaca does not carry. */
function served(symbol: string, src: SourceChoice): boolean {
  if (isCrypto(symbol)) return true
  const route = stockRoute(src.source, src.yahooExtra, symbol)
  return route === 'yahoo' || (route === 'alpaca' && alpacaKnows(symbol))
}

/** Whether the chosen price source serves the index (the DAX only comes from Yahoo). */
export const benchmarkReachable = (bench: string, src: SourceChoice): boolean => served(bench, src)
const candlesOk = served

export function coverageOf(method: MethodId, symbols: string[], ctx: SourceChoice & { hasFinnhub: boolean; hasModel: boolean; daysBack?: number }): CoverageRow[] {
  // The thesis review works on a saved fact sheet and fetches nothing.
  if (method === 'thesis') return []
  const rows: CoverageRow[] = symbols.map((symbol) =>
    candlesOk(symbol, ctx)
      ? { part: 'candles', symbol, state: 'full' }
      : { part: 'candles', symbol, state: 'none', reason: t('Die gewählte Kursquelle hat diesen Wert nicht') }
  )
  const forecast: CoverageRow = ctx.hasModel
    ? { part: 'forecast', state: 'full' }
    : { part: 'forecast', state: 'none', reason: t('Prognosemodell noch nicht geladen – einmal eine Prognose im Chart starten'), fix: 'model' }
  if (method === 'scenarios') return [...rows, forecast]
  const company: CoverageRow = secHome(symbols[0])
    ? { part: 'company', state: 'partial', reason: t('Firmendaten nur bei Firmen mit SEC-Meldung (z. B. SAP, ASML)') }
    : secEligible(symbols[0])
      ? { part: 'company', state: 'full' }
      : { part: 'company', state: 'none', reason: t('Firmendaten nur für Firmen mit US-Börsenmeldung (SEC)') }
  // Home listings are mostly foreign firms with a 20-F or 40-F, which has no quarters.
  if (method === 'quarter') return [...rows, company.state === 'partial' ? { ...company, reason: t('Quartalszahlen nur von Firmen mit US-Quartalsbericht (10-Q)') } : company]
  // A 20-F's risk section passes the check far less often than a 10-K's (probe: 3 of 12).
  if (method === 'filing') return [...rows, company.state === 'partial' ? { ...company, reason: t('Risiken bei Auslandsfirmen nur, wenn der Bericht sauber lesbar ist') } : company]
  // The balance-sheet check compares with nothing.
  if (method === 'balance') return [...rows, company]
  const peers: CoverageRow = { ...company, part: 'peers' }
  if (method === 'peers') return [...rows, company, peers]
  // A set cut-off is a replay, also one of today: the run leaves the description out then.
  const description: CoverageRow =
    company.state === 'none'
      ? { ...company, part: 'description' }
      : ctx.daysBack !== undefined
        ? { part: 'description', state: 'none', reason: t('Bei vergangenem Stichtag weggelassen: der Text ist der heutige') }
        : ctx.source !== 'yahoo' && !(ctx.source === 'alpaca' && ctx.yahooExtra)
          ? { part: 'description', state: 'none', reason: t('Nur mit Yahoo als Kursquelle oder Ergänzung') }
          : { part: 'description', state: 'full' }
  if (method === 'profile') return [...rows, company, description]
  const common = method === 'watchlist' ? commonBenchmark(symbols) : null
  const bench = common ? ('symbol' in common ? common.symbol : null) : benchmarkFor(symbols[0])
  rows.push(
    !bench
      ? { part: 'benchmark', state: 'none', reason: common && 'reason' in common ? common.reason : t('Kein Vergleichsindex für diesen Markt') }
      : benchmarkReachable(bench, ctx)
        ? { part: 'benchmark', symbol: bench, state: 'full' }
        : { part: 'benchmark', symbol: bench, state: 'none', reason: t('Die gewählte Kursquelle hat diesen Index nicht') }
  )
  if (method === 'valuation') return [...rows, company]
  if (method !== 'risk' && method !== 'rating') return rows
  const s = symbols[0]
  const events: CoverageRow = isCrypto(s)
    ? { part: 'events', state: 'none', reason: t('Keine Insider-Daten für Krypto') }
    : GERMAN.test(s)
      ? { part: 'events', state: 'partial', reason: t('Insider von BaFin und, falls gemeldet, SEC; keine Schlagzeilen') }
      : alpacaKnows(s)
        ? ctx.hasFinnhub
          ? { part: 'events', state: 'full' }
          : { part: 'events', state: 'partial', reason: t('Insider von der SEC, falls gemeldet; für Nachrichten und 8-K fehlt der Finnhub-Schlüssel'), fix: 'finnhub' }
        : secHome(s)
          ? { part: 'events', state: 'partial', reason: t('Insider nur, wenn die Firma sie der SEC meldet; keine Schlagzeilen') }
          : { part: 'events', state: 'none', reason: t('Für diese Börse gibt es keine offene Quelle.') }
  // Past cut-off: news reach 30 days back and 8-K 12 months from today (the SEC's insiders have no limit), so a full row is only partial.
  if (events.state === 'full' && (ctx.daysBack ?? 0) >= 1) {
    events.state = 'partial'
    events.reason = t('Nachrichten nur für die letzten 30 Tage, 8-K für 12 Monate')
  }
  rows.push(events)
  // Without the candles' currency: the symbol decides, as in the run when the source gives none.
  rows.push(rateCurrency(s) ? { part: 'riskFree', state: 'full' } : { part: 'riskFree', state: 'none', reason: t('Kein Zins in dieser Währung') })
  return method === 'rating' ? [...rows, company, ...(secEligible(s) ? [peers, description] : []), forecast] : rows
}
