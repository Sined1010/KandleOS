// Market cap (Börsenwert) = last close x shares outstanding x splits since the share count was stated.
import { asOfDay, isGap, type Daily, type Gap } from './asof.ts'
import { t } from '../i18n.ts'
import type { Fundamentals } from '../sec/normalize.ts'

export type MarketCap = { value: number; price: number; shares: number; factor: number; date: string; currency: string; approx?: true }

/** The day from which splits count: a cover count is as of its `end`; a weighted average already knew the splits up to its filing. */
export function shareAnchor(f: Fundamentals): string | null {
  const s = f.latest.shares
  return s ? (s.mark === 'substitute' ? s.filed : s.end) : null
}

export function marketCap(d: Daily, f: Fundamentals, factor: number | Gap): MarketCap | Gap {
  const what = t('Börsenwert')
  const s = f.latest.shares
  const last = d.candles.at(-1)
  if (!s) return { what, reason: t('Aktienzahl nicht gemeldet') }
  if (isGap(factor)) return { what, reason: t('Splits nicht bekannt') }
  if (d.currency !== f.currency) return { what, reason: t('Währung – folgt in Teil 2-2') }
  if (!last) return { what, reason: t('Keine Kurse') }
  const value = last.close * s.value * factor
  if (!Number.isFinite(value) || value <= 0) return { what, reason: t('nicht berechenbar') }
  return {
    value, price: last.close, shares: s.value, factor, date: asOfDay(last.time, d.timeZone), currency: f.currency,
    ...(s.mark === 'substitute' && { approx: true as const })
  }
}
