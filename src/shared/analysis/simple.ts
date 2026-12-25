// The sentence on top comes from the model's rating, not from a probability; trend(...) (40–60 %) applies to forecasts only.
import type { NewAnalysis } from '../../main/analysisRun.ts'
import { fixed } from '../../renderer/src/lib/format.ts'
import { LMSTUDIO_URL, OLLAMA_URL, providerName, runsLocally, type ProviderId, type Rating } from '../agents.ts'
import { t } from '../i18n.ts'
import { BOOK_VERSION, isLate, type BookData, type BookEntry, type BookSettlement } from './book.ts'
import type { RatingResult } from './rating.ts'

export type Direction = 'up' | 'flat' | 'down'

/** Settled live assessments needed per side (up and down) before a tally is meaningful. */
export const BILANZ_MIN = 20

/** Null for a value that is no rating (a damaged or foreign file). */
export function directionOf(r: Rating): Direction | null {
  return r === 'Buy' || r === 'Overweight' ? 'up' : r === 'Hold' ? 'flat' : r === 'Underweight' || r === 'Sell' ? 'down' : null
}

export function headlineOf(a: Pick<NewAnalysis, 'rating' | 'ratingVersion'>): string | null {
  if (!a.rating || a.ratingVersion !== BOOK_VERSION) return null
  const d = directionOf(a.rating.final)
  if (!d) return null
  return d === 'up' ? t('Die Daten deuten eher auf steigende Kurse hin.') : d === 'down' ? t('Die Daten deuten eher auf fallende Kurse hin.') : t('Keine klare Richtung: Für steigende und für fallende Kurse spricht derzeit etwa gleich viel.')
}

// halten/hold only as an imperative, so "halten sich die Waage" and "hold up" stay. sollte/should, a clause that opens
// with "<verb>en Sie" and "steigt … aus." also drop a harmless "Fallen sie weiter" (the safe side).
const ACTION_WORDS =
  /kauf|käuf|übergewicht|untergewicht|sollte|empfehl|einsteig|aussteig|\beinstieg|\bausstieg|\bsteig(?:e|en|t)?\b[^.!?,;]*\b(?:ein|aus)\s*(?:[.!?,;]|$)|mitnehmen|positionen?\s+(?:ab|auf)bauen|positionen?\b[^.!?,;]*\b(?:ab|auf)\s*(?:[.!?,;]|$)|(?:^|[.!?,;:]\s*)[a-zäöüß]+(?:e|er|el)n\s+sie\b|\bhalten sie\b|\blongs?\b|\bshorts?\b|\bbuy|\bsell|overweight|underweight|recommend|\bshould\b|accumulate|\bhold the\b/i
// Market words that only contain an action word; removed before the check. Buying by named third parties is demand, not advice.
const HARMLESS =
  /long-term|short-term|verkaufsdruck|kaufdruck|kaufkraft|buying pressure|selling pressure|as long as|so long as|fall(?:s|ing)? short|short of|sell-?off|ausverkauf|rückkäuf|buyback|einkaufsmanager|(?<=\b(?:konsumenten|verbraucher|kunden|haushalte)\s)kauf(?:en|t|ten)\b(?!\s+sie\b)/gi
// "Sollten die Zinsen steigen, …" / "Should rates rise, …" is an "if": a capital at a sentence's start and a comma to come.
const IF = /(?<=^|[.!?]\s+)(?:Sollten?|Should)(\s[^.!?]*,[^.!?]*[.!?]?)/g
// Not an "if" but advice: a question, the reader or investors anywhere in the sentence, or what to do then.
const ADVICE =
  /\?|\b(?:sie|du|ihre?|deine?|eure?|man|wir|jemand|you|your|we|one|anyone|(?:ab)?warten|wait|avoid|trim|take profits)\b|anleger|aktionär|investor|inhaber|besitzer|sparer|holder|trader|meiden|aufstocken/i

/** runAnalysis saves at most 440 characters; only a foreign file has more, and ACTION_WORDS grows with the square of the length. */
const SENTENCE_MAX = 1000

/** Plain-language reason or risk: no figures (nothing unchecked without a mark) and no action or rating words. */
export function plainSentence(s: string | null | undefined): string | null {
  const x = s?.trim()
  return x && x.length <= SENTENCE_MAX && !/\p{Nd}|%|prozent|percent/iu.test(x) && !ACTION_WORDS.test(x.replace(HARMLESS, ' ').replace(IF, (all, rest: string) => (ADVICE.test(rest) ? all : rest))) ? x : null
}

const shortWord = (d: Direction): string => (d === 'up' ? t('eher steigend') : d === 'down' ? t('eher fallend') : t('keine klare Richtung'))

export function counterLine(r: RatingResult, failed?: string): string {
  const before = r.draft && directionOf(r.draft)
  const after = directionOf(r.final)
  if (failed || !before || !after) return t('Gegenprüfung nicht möglich.')
  return before === after
    ? t('Eine zweite Runde hat die Einschätzung hinterfragt und kam zum selben Ergebnis.')
    : t('Eine zweite Runde hat die Einschätzung hinterfragt und sie geändert (vorher: {kurz}).', { kurz: shortWord(before) })
}

/** What the direction table and the tally count. */
export const inDirections = (e: BookEntry, s: BookSettlement): boolean => s.h === 20 && e.basis.version === BOOK_VERSION && directionOf(e.rating) !== null && !isLate(e)
/** What the table by rating counts (book.ts bookSummary). */
export const inRatings = (e: BookEntry, s: BookSettlement): boolean => (s.excess !== null || s.h === 20) && !isLate(e)

/** Settled 20-day results of current-version entries, with the direction of each. */
function settled20(book: BookData): { dir: Direction; ret: number; excess: number | null }[] {
  const byId = new Map(book.entries.map((e) => [e.id, e]))
  const out: { dir: Direction; ret: number; excess: number | null }[] = []
  for (const s of book.settled) {
    const e = byId.get(s.id)
    const dir = e && directionOf(e.rating)
    if (dir && inDirections(e, s)) out.push({ dir, ret: s.ret, excess: s.excess })
  }
  return out
}

export function tally(book: BookData): { settled: number; up: number; down: number; enough: boolean } {
  const all = settled20(book)
  const up = all.filter((x) => x.dir === 'up').length
  const down = all.filter((x) => x.dir === 'down').length
  return { settled: all.length, up, down, enough: up >= BILANZ_MIN && down >= BILANZ_MIN }
}

export function tallyLine(x: ReturnType<typeof tally>): string {
  return x.enough
    ? t('{n} Einschätzungen abgerechnet – Auswertung im Reiter Buch.', { n: fixed(x.settled, 0) })
    : t('Noch zu wenige abgerechnete Einschätzungen ({n}), um etwas zu sagen.', { n: fixed(x.settled, 0) })
}

export function directionSummary(book: BookData): { dir: Direction; n: number; ret: number; excess: number | null; nExcess: number }[] {
  const all = settled20(book)
  const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / v.length
  return (['up', 'flat', 'down'] as const).flatMap((dir) => {
    const g = all.filter((x) => x.dir === dir)
    if (!g.length) return []
    const ex = g.flatMap((x) => (x.excess === null ? [] : [x.excess]))
    return [{ dir, n: g.length, ret: mean(g.map((x) => x.ret)), excess: ex.length ? mean(ex) : null, nExcess: ex.length }]
  })
}

/**
 * The rating runs of this symbol for the simple part: `shown` is the newest with a headline, `newest` the newest at all
 * (the tabs show it); they differ when the newest gave no usable assessment. The finished run only counts for its own
 * symbol and is the newest; the saved list may still belong to the previous symbol.
 */
export function shownFor(symbol: string, finished: NewAnalysis | null, saved: NewAnalysis[], replay = false): { shown: NewAnalysis | null; newest: NewAnalysis | null } {
  const mine = (a: NewAnalysis) => a.method === 'rating' && a.symbols[0] === symbol
  const rest = saved.filter((a) => mine(a) && a.id !== finished?.id)
  // In replay the latest cut-off leads (a run made later for an earlier day is not the current state), then the newest.
  const all = replay
    ? [...(finished && mine(finished) ? [finished] : []), ...rest].sort((a, b) => b.asOf - a.asOf || b.createdAt - a.createdAt)
    : finished && mine(finished)
      ? [finished, ...rest.sort((a, b) => b.createdAt - a.createdAt)]
      : rest.sort((a, b) => b.createdAt - a.createdAt)
  return { shown: all.find((a) => headlineOf(a) !== null) ?? null, newest: all[0] ?? null }
}

/**
 * The runs the panel may use: in replay only replay runs up to the replay time (nothing from its future); outside it
 * all are listed, but a replay run is never the headline on its own.
 */
export function runsInView(saved: NewAnalysis[], replayTime: number | undefined): { listed: NewAnalysis[]; forHeadline: NewAnalysis[] } {
  if (replayTime === undefined) return { listed: saved, forHeadline: saved.filter((a) => !a.replay) }
  const listed = saved.filter((a) => a.replay === true && a.asOf <= replayTime)
  return { listed, forHeadline: listed }
}

/**
 * The PC's runs for the headline without the ratings a phone handed over after `since` (ms), when the panel began to show
 * them: one that arrives must not take the place of the one being read. With none before, the first to arrive counts. One
 * without a headline was never shown, so it holds back nothing.
 */
export function holdShown(runs: NewAnalysis[], since: number): NewAnalysis[] {
  const upTo = (at: number) => runs.filter((a) => a.method !== 'rating' || (a.gotAt ?? 0) <= at)
  const ratings = runs.filter((a) => a.method === 'rating' && headlineOf(a) !== null)
  return upTo(Math.max(since, Math.min(...ratings.map((a) => a.gotAt ?? 0))))
}

/** „ · Handy“ or „ · PC“ behind a run in the phone's lists, only when a list has runs of both. */
export function placeOf(list: NewAnalysis[]): (a: NewAnalysis) => string {
  const phone = (a: NewAnalysis) => a.from === 'phone'
  const both = list.some(phone) && !list.every(phone)
  return (a) => (both ? ` · ${phone(a) ? t('Handy') : t('PC')}` : '')
}

/** „ · vom Handy“ behind a run the PC took over from a phone (the PC's lists). */
export const takenOver = (a: NewAnalysis): string => (a.from === 'phone' ? ` · ${t('vom Handy')}` : '')

/** Above a table of the PC's book: how many of the results it `counts` are for a phone's rating, and worked out by a phone. */
export function phoneShare(book: BookData, counts: (e: BookEntry, s: BookSettlement) => boolean): string | null {
  const byId = new Map(book.entries.map((e) => [e.id, e]))
  const theirs = book.settled.filter((s) => {
    const e = byId.get(s.id)
    return e?.from === 'phone' && counts(e, s)
  })
  const m = theirs.filter((s) => s.by === 'phone').length
  const n = fixed(theirs.length, 0)
  return !theirs.length ? null : m ? t('davon {n} vom Handy, {m} vom Handy berechnet', { n, m: fixed(m, 0) }) : t('davon {n} vom Handy', { n })
}

/** Where a run sends its data. A local server may stand on another machine, so its address is named. */
export function dataNote(provider: ProviderId, model: string, serverUrl?: string): string {
  if (runsLocally(provider, model))
    return t('Die gesammelten Daten gehen an keine Cloud-KI, nur an dein lokales Modell ({url}).', { url: serverUrl || (provider === 'lmstudio' ? LMSTUDIO_URL : OLLAMA_URL) })
  return t('Das Symbol, die gesammelten Daten und frühere Ergebnisse gehen an {provider}.', { provider: providerName(provider, model) })
}

/** The question before a replay run: a backtest still costs real money with a cloud model; null for a local one. */
export function replayAsk(provider: ProviderId, model: string, costText: string): string | null {
  if (runsLocally(provider, model)) return null
  return t('Replay-Analyse starten? Das ist nur ein Backtest, kostet mit {provider} aber echtes Geld ({cost}).', { provider: providerName(provider, model), cost: costText })
}
