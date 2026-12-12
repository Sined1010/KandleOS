// Reads the rating line and the reason line the model was told to write (RATING_LINE in prompts.ts) and strips them from the report.
import { RATINGS, type Rating } from '../agents.ts'
import { t } from '../i18n.ts'

export type Horizon = 'SHORT' | 'MEDIUM' | 'LONG'
export interface RatingLine {
  rating: Rating
  horizon: Horizon | null
  reason: string | null
}
// What a stored rating keeps; horizon and reason come from the same line as final.
export interface RatingResult {
  final: Rating
  draft: Rating | null
  horizon: Horizon | null
  reason: string | null
}

export const RATING_LABEL: Record<Rating, () => string> = {
  Buy: () => t('Kaufen'),
  Overweight: () => t('Übergewichten'),
  Hold: () => t('Halten'),
  Underweight: () => t('Untergewichten'),
  Sell: () => t('Verkaufen')
}
export const HORIZON_LABEL: Record<Horizon, () => string> = {
  SHORT: () => t('Wochen'),
  MEDIUM: () => t('ein bis drei Monate'),
  LONG: () => t('länger')
}

const HORIZONS: Horizon[] = ['SHORT', 'MEDIUM', 'LONG']
// After the word only ";" or the line end may follow, so a copied template "Buy|Overweight|…" never counts.
const RATING_RE = /KANDLEOS-RATING[\s*:`]*(\w+)[\s*.`]*(?:;|$)\s*(?:[\s*`]*HORIZON[\s*:]*(\w+)[\s*.`]*$)?/i
const REASON_RE = /KANDLEOS-REASON[\s*:]*(.*)$/i

// The last valid rating line and the last reason line count; every KANDLEOS- line leaves the text.
export function readRating(text: string): { line: RatingLine | null; text: string } {
  const lines = text.split(/\r?\n/)
  let found: { rating: Rating; horizon: Horizon | null } | null = null
  let reason: string | null = null
  for (const l of lines) {
    if (l.includes('KANDLEOS-RATING')) {
      const m = RATING_RE.exec(l)
      const rating = RATINGS.find((r) => r.toLowerCase() === m?.[1].toLowerCase())
      if (rating) found = { rating, horizon: HORIZONS.find((h) => h === m?.[2]?.toUpperCase()) ?? null }
    } else if (l.includes('KANDLEOS-REASON')) {
      reason = REASON_RE.exec(l)?.[1].replace(/\*/g, '').trim() || null
    }
  }
  const kept = lines.filter((l) => !l.includes('KANDLEOS-RATING') && !l.includes('KANDLEOS-REASON'))
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop()
  return { line: found && { ...found, reason }, text: kept.join('\n') }
}
