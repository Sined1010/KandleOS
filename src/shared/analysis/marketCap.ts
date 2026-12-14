// Market cap (Börsenwert) = last close x shares outstanding x splits since the share count was stated, in the reporting currency.
import { asOfDay, isGap, type Daily, type Gap } from './asof.ts'
import { t } from '../i18n.ts'
import type { Fundamentals } from '../sec/normalize.ts'
import { alpacaKnows } from '../types.ts'

export type MarketCap = {
  value: number; shares: number; factor: number; date: string; currency: string; approx?: true
  /** The ECB rate the cap was converted with: units of `currency` per 1 `from`. */
  fx?: { rate: number; date: string; from: string }
}

/** Prices quoted in a hundredth of a currency (London pence, Tel Aviv agorot, Johannesburg cents). */
const MINOR_UNITS: Record<string, { cur: string; div: number }> = {
  GBp: { cur: 'GBP', div: 100 },
  GBX: { cur: 'GBP', div: 100 },
  ILA: { cur: 'ILS', div: 100 },
  ZAc: { cur: 'ZAR', div: 100 }
}

/** The currency a price is in after its minor unit is taken out, and the divisor. */
export const priceUnit = (currency: string): { cur: string; div: number } => MINOR_UNITS[currency] ?? { cur: currency, div: 1 }

/**
 * A depositary-receipt line of a 20-F filer, US-listed or a home-venue line found through a US ISIN (`receipt`): one ADR can
 * stand for several shares, so price x share count is no market cap (probe T0-2: 40-F lines trade one to one).
 */
export const isAdr = (symbol: string, f: Fundamentals, receipt = false): boolean => (alpacaKnows(symbol) || receipt) && /^20-F/.test(f.lastAnnual?.form ?? '')

/** The day from which splits count: a cover count is as of its `end`; a weighted average already knew the splits up to its filing. */
export function shareAnchor(f: Fundamentals): string | null {
  const s = f.latest.shares
  return s ? (s.mark === 'substitute' ? s.filed : s.end) : null
}

/** `fx`: units of the reporting currency per 1 unit of the price currency (minor unit taken out); only read when they differ. */
export function marketCap(d: Daily, f: Fundamentals, factor: number | Gap, fx: { rate: number; date: string } | Gap | null): MarketCap | Gap {
  const what = t('Börsenwert')
  const s = f.latest.shares
  const last = d.candles.at(-1)
  const unit = priceUnit(d.currency)
  const convert = unit.cur !== f.currency
  if (!s) return { what, reason: t('Aktienzahl nicht gemeldet') }
  if (isGap(factor)) return { what, reason: t('Splits nicht bekannt') }
  if (!last) return { what, reason: t('Keine Kurse') }
  if (convert && !fx) return { what, reason: t('Wechselkurs nicht verfügbar') }
  if (convert && isGap(fx)) return { what, reason: t('Bestandteil fehlt: {names}', { names: `${fx.what} (${fx.reason})` }) }
  const rate = convert && fx && !isGap(fx) ? fx : null
  const value = (last.close / unit.div) * s.value * factor * (rate?.rate ?? 1)
  if (!Number.isFinite(value) || value <= 0) return { what, reason: t('nicht berechenbar') }
  return {
    value, shares: s.value, factor, date: asOfDay(last.time, d.timeZone), currency: f.currency,
    ...(s.mark === 'substitute' && { approx: true as const }),
    ...(rate && { fx: { rate: rate.rate, date: rate.date, from: unit.cur } })
  }
}
