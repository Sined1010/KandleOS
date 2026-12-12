// Lessons ("Lehren") from settled decision-book entries: a short text without figures about what the 20-day result
// showed, kept in the book and shown to later runs of the same value, but only those finished before their cut-off.
import type { ChatMessage } from '../../main/llm.ts'
import { t } from '../i18n.ts'
import { asOfDay } from './asof.ts'
import { BOOK_VERSION, type BookData, type BookEntry, type BookSettlement } from './book.ts'
import { addFact, type FactSheet } from './facts.ts'
import { checkNumbers } from './numberCheck.ts'
import { RATING_LABEL } from './rating.ts'

export const LESSONS_PER_RUN = 2
export const LESSONS_SHOWN = 5

const MAX_LESSON = 800

const SYSTEM = (lang: 'de' | 'en') =>
  [
    `Write 2 to 4 sentences in ${lang === 'de' ? 'German' : 'English'} as a lesson from a past stock rating: what the 20-day result shows and which part of the stated reasoning it supports or contradicts.`,
    'Judge the rating by the value\'s own return (it states the expected price direction); the index is context only.',
    'Note that 20 trading days can be shorter than the rating\'s horizon, so the result may be too early to judge.',
    'Write no digits at all: no figures, no dates, no percentages. Describe in words, for example "clearly better than the index".',
    'You may read the figures you are given but must not repeat them. Plain text, no Markdown, no rating line.'
  ].join('\n')

export function lessonMessages(e: BookEntry, s20: BookSettlement, lang: 'de' | 'en'): ChatMessage[] {
  const result =
    e.bench && s20.excess !== null && s20.benchRet !== null
      ? `return ${s20.ret.toFixed(2)} %, index ${e.bench} ${s20.benchRet.toFixed(2)} %, excess over the index ${s20.excess.toFixed(2)} %`
      : `return ${s20.ret.toFixed(2)} %, no index`
  const user = [
    `Rating: ${e.rating}`,
    `Horizon: ${e.horizon ?? 'unknown'}`,
    `Reason: ${e.reason}`,
    `Decision day: ${asOfDay(e.asOf, e.timeZone)}`,
    `Result after 20 trading days: ${result}`
  ].join('\n')
  return [
    { role: 'system', content: SYSTEM(lang) },
    { role: 'user', content: user }
  ]
}

// shortcut: a refused lesson is tried again in the next run (at most LESSONS_PER_RUN per run); add a failure counter if a model keeps missing.
export function acceptLesson(text: string, lang: 'de' | 'en'): string | null {
  const r = checkNumbers(text, [], lang)
  const clean = text.trim()
  return r.untagged > 0 || r.mismatched > 0 || !clean ? null : clean.slice(0, MAX_LESSON)
}

/** Lessons a run with cut-off `asOf` may see: the 20-day result must have been finished a day before. */
export function visibleLessons(book: BookData, symbol: string, asOf: number): { e: BookEntry; s20: BookSettlement; lesson: string | null }[] {
  const s20s = new Map(book.settled.filter((s) => s.h === 20 && s.exitTime + 86400 <= asOf).map((s) => [s.id, s]))
  return book.entries
    .filter((e) => e.symbol === symbol && e.basis.version === BOOK_VERSION && s20s.has(e.id))
    .sort((a, b) => b.decidedAt - a.decidedAt)
    .slice(0, LESSONS_SHOWN)
    .map((e) => ({ e, s20: s20s.get(e.id)!, lesson: book.lessons[e.id]?.text ?? null }))
}

export function fillLessons(s: FactSheet, items: ReturnType<typeof visibleLessons>): void {
  for (const { e, s20, lesson } of items) {
    const date = asOfDay(e.asOf, e.timeZone)
    const rating = RATING_LABEL[e.rating]()
    const day = asOfDay(s20.exitTime, e.timeZone)
    const source = t('Entscheidungs-Buch')
    addFact(s, { label: t('Rendite der Bewertung vom {date} ({rating}) nach 20 Handelstagen', { date, rating }), value: s20.ret, unit: 'pct', source, date: day })
    if (s20.excess !== null) {
      addFact(s, { label: t('Überrendite der Bewertung vom {date} ({rating}) nach 20 Handelstagen', { date, rating }), value: s20.excess, unit: 'pct', source, date: day })
    }
    if (lesson) s.notes.push(t('Lehre zur Bewertung vom {date}: {text}', { date, text: lesson }))
  }
}
