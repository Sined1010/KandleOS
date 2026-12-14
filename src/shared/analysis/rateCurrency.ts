// The rate types and which currency's rates apply to a value. A leaf: coverage.ts needs it without methods.ts.
import { alpacaKnows, cryptoQuoteAsset, isCrypto } from '../types.ts'
import type { Gap } from './asof.ts'
import { priceUnit } from './marketCap.ts'

export type Point = { pct: number; date: string }
export type Curve = { day: string; m3: number | null; y2: number | null; y10: number | null }
export type Rates = {
  currency: 'USD' | 'EUR'
  source: string
  /** The newest published day with any tenor; the changes compare it with the marks. */
  now: Curve
  /** Per tenor the newest published value, at most 7 days old, with its own date (an empty field on the newest day is no 0). */
  levels: Record<'m3' | 'y2' | 'y10', Point | null>
  ago3m: Curve | null
  ago12m: Curve | null
  inflation: (Point & { kind: 'expected' | 'reported'; source: string }) | Gap
  deposit: Point | Gap | null
  /** USD only, with a FRED key: the reported CPI change over a year as published at the cut-off. */
  reported?: (Point & { source: 'FRED' }) | Gap
}
export type ShortRate = (Point & { source: string }) | Gap

const EUR_ENDINGS = /\.(DE|F|AS|PA|MI|MC|BR|VI|HE|LS|IR)$/
const QUOTE_USD = new Set(['USD', 'USDT', 'USDC', 'FDUSD', 'DAI'])
const asRate = (cur: string): 'USD' | 'EUR' | null => (QUOTE_USD.has(cur) ? 'USD' : cur === 'EUR' ? 'EUR' : null)

/** The currency whose rates apply to a value; null where there are none (never the US rate for a Swiss share). */
export function rateCurrency(symbol: string, currency?: string): 'USD' | 'EUR' | null {
  if (currency) return asRate(priceUnit(currency).cur)
  if (isCrypto(symbol)) return asRate(cryptoQuoteAsset(symbol))
  // The crypto pattern knows no EUR quote, so BTCEUR is read by its ending here.
  if (EUR_ENDINGS.test(symbol) || /^[A-Z0-9]{2,}EUR$/.test(symbol)) return 'EUR'
  return alpacaKnows(symbol) ? 'USD' : null
}
