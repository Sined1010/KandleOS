// Reads the rating, reason and risk lines the model was told to write (RATING_LINE in prompts.ts) and strips them from the report.
import { RATINGS, type Rating } from '../agents.ts'
import { t } from '../i18n.ts'

export type Horizon = 'SHORT' | 'MEDIUM' | 'LONG'
export interface RatingLine {
  rating: Rating
  horizon: Horizon | null
  reason: string | null
  risk: string | null
}
// What a stored rating keeps; horizon and reason come from the same line as final.
export interface RatingResult {
  final: Rating
  draft: Rating | null
  /** The counter-review's rating, when a final report followed it (stage 2-5); absent before. */
  counter?: Rating | null
  horizon: Horizon | null
  reason: string | null
  risk: string | null
}

/** The rating states an expected price direction; it never tells the reader to buy, hold or sell. */
export const RATING_LABEL: Record<Rating, () => string> = {
  Buy: () => t('deutlich steigend'),
  Overweight: () => t('eher steigend'),
  Hold: () => t('keine klare Richtung'),
  Underweight: () => t('eher fallend'),
  Sell: () => t('deutlich fallend')
}
export const HORIZON_LABEL: Record<Horizon, () => string> = {
  SHORT: () => t('Wochen'),
  MEDIUM: () => t('ein bis drei Monate'),
  LONG: () => t('länger als drei Monate')
}

const HORIZONS: Horizon[] = ['SHORT', 'MEDIUM', 'LONG']
// After the word only ";" or the line end may follow, so a copied template "Buy|Overweight|…" never counts.
const RATING_RE = /KANDLEOS-RATING[\s*:`]*(\w+)[\s*.`]*(?:;|$)\s*(?:[\s*`]*HORIZON[\s*:]*(\w+)[\s*.`]*$)?/i
// Only at the start of a line, behind signs (list, bold, emoji) but no word and no quotation mark: a quoted headline may
// hold a mark too.
const MARK_RE = /^(?:[^\p{L}\p{N}„“”"«»‚‘’']|\d+[.)])*KANDLEOS-(RATING|REASON|RISK)/u
// What follows the mark on its line. A copied placeholder "<one sentence …>" is no sentence.
const sentence = (line: string, mark: string): string | null => {
  const s = line.slice(line.indexOf(mark) + mark.length).replace(/^[\s*:]+/, '').replace(/\*/g, '').trim()
  return s && !s.startsWith('<') ? s : null
}

// The last valid rating line and the last reason line count; every KANDLEOS- line leaves the text.
export function readRating(text: string): { line: RatingLine | null; text: string } {
  const lines = text.split(/\r?\n/)
  let found: { rating: Rating; horizon: Horizon | null } | null = null
  let reason: string | null = null
  let risk: string | null = null
  const kept: string[] = []
  for (const l of lines) {
    const mark = MARK_RE.exec(l)?.[1]
    if (!mark) kept.push(l)
    else if (mark === 'RATING') {
      const m = RATING_RE.exec(l)
      const rating = RATINGS.find((r) => r.toLowerCase() === m?.[1].toLowerCase())
      if (rating) found = { rating, horizon: HORIZONS.find((h) => h === m?.[2]?.toUpperCase()) ?? null }
    } else if (mark === 'REASON') reason = sentence(l, 'KANDLEOS-REASON')
    else risk = sentence(l, 'KANDLEOS-RISK')
  }
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop()
  return { line: found && { ...found, reason, risk }, text: kept.join('\n') }
}
