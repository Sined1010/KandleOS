// Daily Binance candles for the main process (the analysis): the window loads its charts itself (marketData.ts).
import { BINANCE_API, kline } from '../shared/binance.ts'
import { t } from '../shared/i18n.ts'
import type { Candle } from '../shared/types.ts'
import { http } from './http.ts'

/** The newest `limit` daily candles of a Binance pair, the running day included. */
export async function binanceDaily(symbol: string, limit: number): Promise<Candle[]> {
  const res = await http(`${BINANCE_API}/klines?symbol=${symbol}&interval=1d&limit=${limit}`, { timeoutMs: 15_000 })
  if (!res.ok) throw new Error(t('Binance: {symbol} nicht gefunden (HTTP {status})', { symbol, status: res.status }))
  return ((await res.json()) as (string | number)[][]).map(kline)
}
