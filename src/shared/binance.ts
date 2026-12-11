// Binance's REST address, bar sizes and kline rows: shared by the window's charts (services/marketData.ts) and the
// main process's analysis data (data/binance.ts).
import type { Candle, Timeframe } from './types.ts'

export const BINANCE_API = 'https://api.binance.com/api/v3'

// Binance has no candles longer than a month: quarters, half-years and years are built from monthly ones.
export const BINANCE_TF: Record<Timeframe, string> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '2h': '2h',
  '4h': '4h',
  '1D': '1d',
  '1W': '1w',
  '1M': '1M',
  '3M': '1M',
  '6M': '1M',
  '12M': '1M'
}

export const kline = (k: (string | number)[]): Candle => ({
  time: Number(k[0]) / 1000,
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: +k[5]
})
