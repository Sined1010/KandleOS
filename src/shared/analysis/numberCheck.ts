// Checks a report against its fact sheet: every figure needs the id of a fact right after it ("12,3 % [4]"), and the
// figure must be that fact's value as rounded; up to 3 words later in the same clause, the id counts only when it fits. Untagged figures get " [?]", wrong ones "[n≠]"; nothing is deleted.
// Periods (SMA 200, 20 Tage), dates, years, list numbers, names with digits (8-K, Q3, Szenario 2) and quoted text do not count.
import type { Fact } from './facts.ts'
import type { MethodId } from './coverage.ts'

/** Fixed figures a method's guide talks about (RSI 30/70, VaR at 95 %, the number of values compared). */
export const ALLOWED: Record<MethodId, readonly number[]> = {
  technical: [20, 30, 50, 70, 80, 200],
  risk: [1, 5, 95, 99],
  compare: [2, 3, 4, 5],
  // Cluster threshold, count and weights are facts with ids.
  watchlist: [],
  // Horizons stand as periods ("nach 5 Handelstagen"); quantile levels like 80 % are facts with ids.
  scenarios: [],
  // Technical and risk without 80, so an untagged "80 %" stands out.
  rating: [1, 5, 20, 30, 50, 70, 95, 99, 200],
  // Never used: the thesis review checks with ALLOWED of the analysis it reviews.
  thesis: [],
  // The F-Score's total (9, or the sheet's testable points) is exempt only right after "von"/"of", never on its own.
  balance: [],
  valuation: [],
  profile: []
}

/** A figure as written in the report's language: German 1.234,56, English 1,234.56; both minus signs. */
export function parseNumber(token: string, lang: 'de' | 'en'): { value: number; decimals: number } | null {
  const neg = /^[-−]/.test(token)
  const body = token.replace(/^[-−+]/, '')
  const [group, dec] = lang === 'de' ? ['.', ','] : [',', '.']
  if (!/^\d[\d.,]*$/.test(body) || body.split(dec).length > 2) return null
  const [whole, frac = ''] = body.split(dec)
  const value = Number(whole.split(group).join('') + (frac ? '.' + frac : ''))
  if (!Number.isFinite(value)) return null
  return { value: neg ? -value : value, decimals: frac.length }
}

const MONTHS_DE = 'Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember'
const MONTHS_EN = 'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec'
// Text in quotation marks; only a headline of the sheet (its notes) is left unchecked, anything else could hide a figure.
const QUOTE = /„([^“\n]*)“|"([^"\n]*)"|“([^”\n]*)”/g
// Text that is not checked at all.
const skipFor = (lang: 'de' | 'en'): RegExp[] => [
  /^#+ +\d+(?:\.\d+)*[.)]?\s/gm, // numbered headings (## 2.1 Momentum)
  /^\*\*\d+(?:\.\d+)*[.)]?\s/gm, // bold ones (**1. Trend**)
  /^\s*\d+[.)]\s/gm, // list numbers
  /^\|\s*\d{1,2}\s*(?=\|)/gm, // the rank in a table's first cell (| 1 | AAPL |)
  /\[\d+(?:\s*[,-]\s*\d+)*≠?\]|\[\?\]/g, // ids, id ranges ([9-10]) and marks
  /\b\d{1,2}:\d{2}\b/g, // times
  /\b0 = (unten|lower), 1 = (oben|upper)\b/g, // the %B label
  /\d{4}-\d{2}-\d{2}/g,
  // German dates (10.12.); in English this would swallow a decimal at a sentence's end ("at 12.34.").
  ...(lang === 'de' ? [/\b\d{1,2}\.\d{1,2}\.(\d{2,4})?/g] : []),
  new RegExp(`\\b\\d{1,2}\\.?\\s?(${MONTHS_DE}|${MONTHS_EN})\\b(\\s\\d{4})?`, 'g'),
  new RegExp(`\\b(${MONTHS_DE}|${MONTHS_EN})\\s\\d{1,2}(,\\s?\\d{4})?\\b`, 'g'),
  /S&P\s?\d+/g,
  // A pre-mortem's numbered scenario: one digit before a heading's colon, bold end, dash, clause end or a named case
  // ("Scenario 2:", "Szenario 3 –", "Scenario 2 (bear case)"); "Szenario 7 € …" or "scenario 3 analysts" stay figures.
  /\b(?:Szenario|Scenario)\s+\d(?=\s*(?:[:)]|\*\*|-\s|[.,](?!\d)|\s\((?=[A-Za-zÄÖÜäöü])|$))/gim,
  // The RSI scale ("Skala von 0 bis 100"), never a range with decimals, thousands or a unit.
  /\b(?:Skala|scale)\s+(?:(?:von|from|of|zwischen|between)\s+)?0\s*(?:bis|to|und|and|-)\s*100(?![.,]?\d|\s*(?:%|Prozent|percent))/gi
]
const PERIOD_WORDS =
  'Tag|Tage|Tagen|Tages|Handelstag|Handelstage|Handelstagen|Woche|Wochen|Monat|Monate|Monaten|Jahr|Jahre|Jahren|Sitzung|Sitzungen|day|days|week|weeks|month|months|year|years|session|sessions|trading days?'
// "20 Tage"; in German also the ordinal "3. Handelstag" (in English "was 12. Days later" ends a sentence).
const PERIOD = { de: new RegExp(`^\\.?[\\s-]*(${PERIOD_WORDS})\\b`, 'i'), en: new RegExp(`^[\\s-]*(${PERIOD_WORDS})\\b`, 'i') }
// A usual period in a list that shares the period word: "12 und 26 Tage", "12, 26 und 9 Tage", "12- and 26-day".
// It needs a conjunction, and no time phrase follows ("bei 100, 20 Tage zuvor" is a price).
const PERIOD_LIST = new RegExp(
  `^(?:-?\\s*,\\s*\\d+)*-?\\s*(?:und|and|oder|or)\\s*\\d+[\\s-]*(${PERIOD_WORDS})\\b(?!\\s+(?:zuvor|vorher|früher|später|danach|nach|ago|earlier|later|after|before))`,
  'i'
)
// The id a few words later in the same clause ("2,77 % darunter [3]"): no other figure, bracket, table border or clause end.
const LATE_TAG = /^([^\d[\]().,;:!?|\n]{1,40}?)(\[\d+(?:\s*[,-]\s*\d+)*\])/
// An indicator's period (RSI 14, MACD (12, 26, 9)): a whole number right after the name or inside its brackets.
// Right after the name (RSI 14), or inside its brackets, also after a second word: Bollinger-Bänder (20, 2), MACD line
// (12, 26, 9). "RSI-Wert 85" is a value.
const INDICATOR =
  /\b(SMA|EMA|MA|GD|RSI|ATR|MACD|ADX|Bollinger|Stochastik|Stochastic)\)?(?:(?:[- ][A-Za-zÄÖÜäöüß]+)?\s*\(\s*[\d,\s]*|\s*)$/i
// A year after these is a date, even before a capitals word ("In 2026 AAPL", "Q3 2025 EPS").
const YEAR_BEFORE = /\b(in|im|seit|since|bis|until|von|from|to|Q[1-4]|FY|H[12])\s*$/i
// Units of the fact sheet: any currency code (JPY, CHF, the pence of London's GBp) and the quote coins (USDT, FDUSD).
const UNIT = /^(\s?(%|€|\$|£|¥|×|(US-Dollar|Dollar|Euro|Yen|GBp|[A-Z]{3,5}|Prozent|percent|x)(?![A-Za-z])))?/
// The id may follow bold or italic markers (**12,3 %** [4]) or a closing bracket ((–1,20 %) [14]), stand in brackets
// (12,3 % ([4])) or come with more ids ([4, 6], [9][10][11]).
const TAG = /^[*_]{0,2}\)?\s?\(?((?:\[\d+(?:\s*[,-]\s*\d+)*\]\s?)+)/
const IDS = String.raw`\[\d+(?:\s*[,-]\s*\d+)*\]`
// "von (möglichen)", "(out) of (a possible)" or a slash between a score and its total.
const OF = String.raw`(?:\s+(?:von(?:\s+möglichen)?|(?:out\s+)?of(?:\s+a\s+possible)?)\s+|\s*\/\s*)`
const POINTS = String.raw`\s+(?:prüfbaren\s+|testable\s+|möglichen\s+|possible\s+)?(?:Punkten|points)\b`
// A score out of a fixed total, its id after the total: "7 von 9 Punkten [4]", "6 of 8 testable points [4]", and with an
// F-Score's id right after the total also "7 out of a possible 9 [4]", "7/9 [4]". Without the id the score is untagged,
// even when it is an allowed figure (1 and 5 in the rating).
const SCORE_OF = new RegExp(`^${OF}(\\d+)(?:${POINTS}(?:\\s?(${IDS}))?|\\s?(${IDS}))`)
// A score formulation is recognised for these totals; it passes only for 9 or the sheet's testable points.
const SCORE_TOTALS = [8, 9]
// A figure up to three words after a score name is the score: ALLOWED does not cover it.
const SCORE_NAME = /(?:\b[FZM]-?\s?[Ss]core|\bPiotroski|\bAltman|\bBeneish|(?<![\p{L}\d])Z[′″’']{1,2})(?:[\s*:=|]*[^\s\d.,;:!?()[\]|*=]+){0,3}[\s*:=|]*$/u
const TOTAL_BEFORE = new RegExp(`\\d${OF}$`)
const TOTAL_AFTER = new RegExp(`^${POINTS}`)
// The total after a score that carries its own id: "7 [4] von 9"; a total with an id of its own is checked as usual.
const TOTAL_NEXT = new RegExp(`^${OF}(\\d+)(?![\\d.,]\\d|[*_]{0,2}\\)?\\s?\\(?\\[)`)
// The F-Score itself, not its count of testable points.
const isScore = (f: Fact | undefined): boolean => !!f && f.label.endsWith('F-Score')
const NUMBER = /[-−]?\d[\d.,]*\d|[-−]?\d/g

/** The ids of a tag: "4, 6" and a short range "9-10" (a long one, "1-29", cites only its ends). */
const idsOf = (tag: string): number[] =>
  tag.split(/\s*,\s*/).flatMap((part) => {
    const [a, b = a] = part.split(/\s*-\s*/).map(Number)
    return b >= a && b - a < 5 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a, b]
  })

/**
 * The report as the rules read it, of the same length so positions stay valid: typographic hyphens and the en dash
 * as "-" (52‑Wochen, 2026‑12‑05, –4,2 %), and a narrow or no-break space between digit groups (46 920,25) as the
 * language's thousands separator. A normal space never joins figures ("SMA 50 200"). The dot of "Mrd." inside a
 * sentence before a currency (with any of these spaces) is no clause end, so the id after "3.120 Mrd. USD [1]" still reaches the figure.
 */
const readable = (report: string, lang: 'de' | 'en'): string =>
  report
    .replace(/[‐-–]/g, '-')
    .replace(/\bMrd\.(?=[ \u00A0\u202F](?:[A-Z]{3,5}\b|€|\$|US-Dollar|Dollar|Euro|Yen))/g, 'Mrd ')
    .replace(/(?<![\d.,])\d{1,3}(?:[   ]\d{3})+(?!\d)/g, (m) => m.replace(/[   ]/g, lang === 'de' ? '.' : ','))

/** Quotation for comparing: typographic apostrophes and dashes as plain ones, spaces collapsed. */
const plainQuote = (s: string): string => s.replace(/[’‘`]/g, "'").replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim()

export function checkNumbers(
  report: string,
  facts: Fact[],
  lang: 'de' | 'en',
  allowed: readonly number[] = [],
  headlines: readonly string[] = []
): { text: string; untagged: number; mismatched: number } {
  // Rules read `seen`; the marks go into the report itself.
  const seen = readable(report, lang)
  const skipped: [number, number][] = []
  for (const re of skipFor(lang)) for (const m of seen.matchAll(re)) skipped.push([m.index, m.index + m[0].length])
  // Quoted parts of the headline notes; a quote counts only when it is a real piece of one (3 words or 12 characters).
  const quoted = headlines.flatMap((h) => [...readable(h, lang).matchAll(QUOTE)].map((q) => plainQuote(q[1] ?? q[2] ?? q[3])))
  for (const m of seen.matchAll(QUOTE)) {
    const inner = plainQuote(m[1] ?? m[2] ?? m[3])
    const long = inner.length >= 12 || inner.split(' ').length >= 3
    if (long && quoted.some((q) => q.includes(inner))) skipped.push([m.index, m.index + m[0].length])
  }
  const inSkip = (a: number, b: number) => skipped.some(([s, e]) => a < e && b > s)
  // The total of a score that passed: its own id (if any) belongs to the score. `m` starts at `from`, the total is its first figure.
  const skipTotal = (from: number, m: RegExpExecArray) => {
    const at = from + m[0].search(/\d/)
    skipped.push([at, at + m[1].length])
  }
  const byId = new Map(facts.map((f) => [f.id, f]))
  const totals = [9, ...facts.filter((f) => /(prüfbare Punkte|testable points)$/.test(f.label)).map((f) => f.value)]
  const periods = new Set([2, 3, 5, 9, 10, 12, 14, 20, 26, 50, 100, 200, ...facts.flatMap((f) => f.label.split(/\D+/).filter(Boolean).map(Number))])
  // Edits as [position, length to replace, new text], applied from the end.
  const edits: [number, number, string][] = []
  const tagged: [number, number][] = [] // the ids right after a figure, checked with it
  let untagged = 0
  let mismatched = 0

  for (const m of seen.matchAll(NUMBER)) {
    let start = m.index
    const end = start + m[0].length
    if (inSkip(start, end)) continue
    let token = m[0]
    // A hyphen right after a figure, an id or a unit is a dash between two figures (92,30-138,50, 3,1 %–4,2 %), not a minus.
    if (token.startsWith('-') && /(?:[\d\]%€$£¥]|\b[A-Z]{3,5})$/.test(seen.slice(0, start))) {
      token = token.slice(1)
      start++
    }
    const before = seen.slice(Math.max(0, start - 40), start)
    const after = seen.slice(end)
    // Digits that belong to a name: SMA50, Q3, 8-K, 10-Q.
    if (/[A-Za-zÄÖÜäöüß]$/.test(before) || /^-?[A-Za-zÄÖÜäöüß]/.test(after)) continue
    // A numeric ticker with its exchange: 7203.T, 0700.HK, 600519.SS.
    if (/^\.[A-Z]{1,2}\b/.test(after)) continue
    if (PERIOD[lang].test(after)) continue
    const parsed = parseNumber(token, lang)
    if (!parsed) continue
    const plain = !token.includes('.') && !token.includes(',')
    if (plain && periods.has(parsed.value) && PERIOD_LIST.test(after)) continue
    const unit = UNIT.exec(after)?.[0] ?? ''
    const tag = TAG.exec(after.slice(unit.length))
    // Inside an indicator's brackets a group (12,26,9) is its periods too; one comma only for Bollinger (20,2), since
    // "RSI (63,2)" is a German decimal.
    const group = /\(\s*$/.test(before) && (/^\d+(,\d+){2,}$/.test(token) || (/^\d+,\d+$/.test(token) && /Bollinger[^(]*\(\s*$/i.test(before)))
    // Untagged, only a usual period or one of the sheet's labels counts as a period: "(RSI) 85" is a value.
    if (!tag && INDICATOR.test(before) && ((plain && periods.has(parsed.value)) || group)) continue
    const citedBy = (ids: string) => [...ids.matchAll(/\[([^\]]+)\]/g)].flatMap((b) => idsOf(b[1])).map((id) => byId.get(id))
    // With two ids the figure must fit one of them.
    const fits = (fact: Fact | undefined): boolean => {
      if (!fact) return false
      const tol = Math.max(0.5 * 10 ** -parsed.decimals, 0.0005 * Math.abs(fact.value)) + 1e-9
      // "fell by 4,2 %" for −4,2 is fine; a sign written out must match ("+4,2 %" for −4,2 is not).
      const signed = /^[-−]/.test(token) || before.endsWith('+')
      const wrongSign = signed && !fact.signless && fact.value !== 0 && parsed.value !== 0 && Math.sign(fact.value) !== (before.endsWith('+') ? 1 : Math.sign(parsed.value))
      return !wrongSign && Math.abs(Math.abs(parsed.value) - Math.abs(fact.value)) <= tol
    }
    if (tag) {
      tagged.push([end + unit.length, end + unit.length + tag[0].length])
      const cited = citedBy(tag[1])
      // "SMA 200 [6]": the id cites the indicator, whose label carries the period.
      if (plain && INDICATOR.test(before) && cited.some((f) => f?.label.split(/\D+/).includes(token))) continue
      // Every id must exist: a fitting one does not excuse an unknown one ([1, 99]).
      if (!cited.some(fits) || cited.some((f) => !f)) {
        mismatched++
        edits.push([end + unit.length + tag[0].indexOf(']'), 0, '≠'])
      } else if (plain && cited.some((f) => isScore(f) && fits(f))) {
        // "7 [4] von 9": the total after a fitting F-Score needs no id.
        const from = end + unit.length + tag[0].trimEnd().length
        const next = TOTAL_NEXT.exec(seen.slice(from))
        if (next && totals.includes(Number(next[1]))) skipTotal(from, next)
      }
      continue
    }
    // Before the fixed figures: a score out of its total must fit the id after the total, even when it is 8 or 9.
    const scoreOf = plain && SCORE_OF.exec(after)
    // Without the points word only an F-Score's id makes "7/9 [4]" a score.
    if (scoreOf && SCORE_TOTALS.includes(Number(scoreOf[1])) && (scoreOf[3] === undefined || citedBy(scoreOf[3]).some(isScore))) {
      const ids = scoreOf[2] ?? scoreOf[3]
      const cited = ids ? citedBy(ids) : []
      if (cited.some(fits) && cited.every(Boolean)) {
        // A wrong total stays checked on its own (it gets its mark).
        if (totals.includes(Number(scoreOf[1]))) skipTotal(end, scoreOf)
      } else {
        untagged++
        edits.push([end + unit.length, 0, ' [?]'])
      }
      continue
    }
    if (plain && totals.includes(parsed.value) && TOTAL_BEFORE.test(before) && TOTAL_AFTER.test(after)) continue
    if (allowed.includes(parsed.value) && plain && !SCORE_NAME.test(before)) continue
    // A year on its own ("2050 USD" is a price).
    if ((!unit || YEAR_BEFORE.test(before)) && plain && token.length === 4 && parsed.value >= 1990 && parsed.value <= 2100) continue
    // A late id counts only for a figure with a unit or decimals, and only when its value fits: otherwise the figure
    // stays untagged, the id may cite something else ("Rund 3 Analysten … [7]" for 3,1 %).
    const lateTag = (unit || !plain) && LATE_TAG.exec(after.slice(unit.length))
    if (lateTag && lateTag[1].trim().split(/\s+/).length <= 3) {
      const cited = citedBy(lateTag[2])
      if (cited.some(fits) && cited.every(Boolean)) continue
    }
    untagged++
    edits.push([end + unit.length, 0, ' [?]'])
  }
  // An id the sheet does not have, also without a figure ("Schlagzeilen: keine [14]" on a sheet of 13 facts).
  for (const m of seen.matchAll(/\[(\d+(?:\s*[,-]\s*\d+)*)\]/g)) {
    if (tagged.some(([s, e]) => m.index >= s && m.index < e) || idsOf(m[1]).every((id) => byId.has(id))) continue
    mismatched++
    edits.push([m.index + m[0].length - 1, 0, '≠'])
  }
  let text = report
  for (const [at, len, put] of edits.sort((a, b) => b[0] - a[0])) text = text.slice(0, at) + put + text.slice(at + len)
  return { text, untagged, mismatched }
}
