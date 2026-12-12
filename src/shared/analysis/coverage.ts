// What an analysis can get before it starts (design 2026-12-10, "Abdeckung"): per value and kind of data full,
// partial or none, with the reason. Nothing is left out silently.
import { t } from '../i18n.ts'
import { alpacaKnows, cryptoQuoteAsset, isCrypto, stockRoute, type StockSource } from '../types.ts'

export type MethodId = 'technical' | 'risk' | 'compare' | 'scenarios' | 'rating' | 'thesis'
export type CoverageRow = { part: 'candles' | 'benchmark' | 'events' | 'riskFree' | 'forecast'; symbol?: string; state: 'full' | 'partial' | 'none'; reason?: string }
export type SourceChoice = { source: StockSource | null; yahooExtra: boolean }

const GERMAN = /\.(DE|F)$/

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

/** Whether the chosen price source has a value: stockRoute names Alpaca even for listings Alpaca does not carry. */
function served(symbol: string, src: SourceChoice): boolean {
  if (isCrypto(symbol)) return true
  const route = stockRoute(src.source, src.yahooExtra, symbol)
  return route === 'yahoo' || (route === 'alpaca' && alpacaKnows(symbol))
}

/** Whether the chosen price source serves the index (the DAX only comes from Yahoo). */
export const benchmarkReachable = (bench: string, src: SourceChoice): boolean => served(bench, src)
const candlesOk = served

export function coverageOf(method: MethodId, symbols: string[], ctx: SourceChoice & { hasFinnhub: boolean; hasFred: boolean; hasModel: boolean }): CoverageRow[] {
  // The thesis review works on a saved fact sheet and fetches nothing.
  if (method === 'thesis') return []
  const rows: CoverageRow[] = symbols.map((symbol) =>
    candlesOk(symbol, ctx)
      ? { part: 'candles', symbol, state: 'full' }
      : { part: 'candles', symbol, state: 'none', reason: t('Die gewählte Kursquelle hat diesen Wert nicht') }
  )
  const forecast: CoverageRow = ctx.hasModel
    ? { part: 'forecast', state: 'full' }
    : { part: 'forecast', state: 'none', reason: t('Prognosemodell noch nicht geladen – einmal eine Prognose im Chart starten') }
  if (method === 'scenarios') return [...rows, forecast]
  const bench = benchmarkFor(symbols[0])
  rows.push(
    !bench
      ? { part: 'benchmark', state: 'none', reason: t('Kein Vergleichsindex für diesen Markt') }
      : benchmarkReachable(bench, ctx)
        ? { part: 'benchmark', symbol: bench, state: 'full' }
        : { part: 'benchmark', symbol: bench, state: 'none', reason: t('Die gewählte Kursquelle hat diesen Index nicht') }
  )
  if (method !== 'risk' && method !== 'rating') return rows
  const s = symbols[0]
  rows.push(
    isCrypto(s)
      ? { part: 'events', state: 'none', reason: t('Keine Insider-Daten für Krypto') }
      : GERMAN.test(s)
        ? { part: 'events', state: 'partial', reason: t('Insider nur bei deutschen Unternehmen (BaFin), keine Schlagzeilen') }
        : alpacaKnows(s)
          ? ctx.hasFinnhub
            ? { part: 'events', state: 'full' }
            : { part: 'events', state: 'partial', reason: t('Kein Finnhub-Schlüssel') }
          : { part: 'events', state: 'none', reason: t('Für diese Börse gibt es keine offene Quelle.') }
  )
  rows.push(ctx.hasFred ? { part: 'riskFree', state: 'full' } : { part: 'riskFree', state: 'none', reason: t('Kein FRED-Schlüssel: Kennzahlen ohne Zins') })
  return method === 'rating' ? [...rows, forecast] : rows
}
