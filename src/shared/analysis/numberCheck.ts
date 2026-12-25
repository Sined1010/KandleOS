// Checks a report against its fact sheet: every figure needs the id of a fact right after it ("12,3 % [4]"), and the
// figure must be that fact's value as rounded; up to 3 words later in the same clause, the id counts only when it fits (a whole figure: when it cites a count of that value). Untagged figures get " [?]", wrong ones "[n≠]"; nothing is deleted.
// Periods (SMA 200, 20 Tage), dates, years, list numbers, names with digits (8-K, Q3, Form 4, Szenario 2, a firm's "Phillips 66") and quoted text do not count.
// A long quote on a sheet with foreign text must stand in it word for word, else it gets " [z≠]".
// A falling return written without a sign needs a direction word in its sentence ("fell 7,39 %"), else it is wrong.
import type { Fact } from './facts.ts'
import { normQuote } from '../sec/filingText.ts'
import type { MethodId } from './coverage.ts'
import { LIMITS } from './phoneRules.ts'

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
  profile: [],
  peers: [],
  quarter: [],
  filing: []
}

/** With bareOnly, the allowed figures that may still carry a unit: the VaR levels ("95 %") name the measure, they are no value. */
export const ALLOWED_WITH_UNIT: Partial<Record<MethodId, readonly number[]>> = { rating: [95, 99] }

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
// Bounded, as every search here that runs on: without its end mark each start would read to the end of the line.
const QUOTE = /„([^“\n]{0,1000})“|"([^"\n]{0,1000})"|“([^”\n]{0,1000})”/g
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
  // Both days of a range (2. bis 25. Juni, 2-25 June, June 2-25); a day needs its dot or a tight dash: "stieg auf 5 bis 25. Juni" and "In June 20-25 analysts" hold figures.
  new RegExp(`(?<![\\d.,])\\d{1,2}(?:\\.${GAP}(?:bis|und|-)${GAP}|\\.?-)(?=\\d{1,2}\\.?\\s?(?:${MONTHS_DE}|${MONTHS_EN})\\b)`, 'g'),
  new RegExp(`\\b(?:${MONTHS_EN})\\s\\d{1,2}-\\d{1,2}(?=,?\\s\\d{4}\\b|[),;:.](?!\\d)|$)`, 'gm'),
  new RegExp(`\\b\\d{1,2}\\.?\\s?(${MONTHS_DE}|${MONTHS_EN})\\b(\\s\\d{4})?`, 'g'),
  new RegExp(`\\b(${MONTHS_DE}|${MONTHS_EN})\\s\\d{1,2}(,\\s?\\d{4})?\\b`, 'g'),
  /S&P\s?\d+/g,
  /\b10b5-1\b(?![.,]\d)/gi, // the rule for fixed trading plans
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
  `^(?:-?\\s*,\\s*\\d+){0,10}-?\\s*(?:und|and|oder|or)\\s*\\d+[\\s-]*(${PERIOD_WORDS})\\b(?!\\s+(?:zuvor|vorher|früher|später|danach|nach|ago|earlier|later|after|before))`,
  'i'
)
// The id a few words later in the same clause ("2,77 % darunter [3]"): no other figure, bracket, table border or clause end.
// Up to 3 words, 10 for a figure with decimals, but not past a second statement, whose id it is then ("wuchs um 4,81 % und
// der Kurs liegt unter dem Schnitt [8]"), nor for a level compared with the cited one (see farIdFits).
const NEW_STATEMENT = /(?<!\p{L})(?:und|oder|aber|doch|während|obwohl|wobei|passt|ist|sind|war|waren|and|or|but|while|although|though|whereas|is|are|was|were)(?!\p{L})|\s[-–—]\s/iu
// Up to the figure, past filler words, bold or italics and a currency ("mit **rund 4,10 %**", "is only $289.83").
const TO_FIGURE =
  '\\s+(?:[*_≈~$€£]\\s*|(?:rund|etwa|circa|ca\\.|knapp|gut|fast|nur|derzeit|aktuell|ungefähr|about|around|roughly|nearly|almost|approximately|only|just|currently|USD|EUR)\\s+)*$'
const LEVEL_BEFORE = new RegExp(`(?<!\\p{L})(?:mit|bei|von|with|at|of)${TO_FIGURE}`, 'iu')
const IS_BEFORE = new RegExp(`(?<!\\p{L})(?:ist|war|beträgt|betrug|erreicht|erreichte|is|was|reaches|reached)${TO_FIGURE}`, 'iu')
const COMPARED = /(?<!\p{L})(?:gegenüber|gegen|vergleich|verglichen|versus|vs|against|compared|comparison|relative)(?!\p{L})/iu
const MORE_OR_LESS = /^[\s*_]*(?:höher|niedriger|größer|kleiner|mehr|weniger|higher|lower|larger|smaller|more|less)(?!\p{L})/iu
const SIDE_REMARK = /(?<!\p{L})(?:trotz|despite|(?<!als )bei)(?!\p{L})/iu
// Facts that are a comparison themselves: "liegt mit 17,74 % unter dem Hoch [3]" is right about the distance [3].
// shortcut: two such facts swapped (the beta's value given for the correlation) pass with a far id; compare the subject with the label when a report does it.
const RELATION = /abstand|veränderung|fehler|beta|korrelation|distance|change|error|correlation/i
const GROWTH = /wachstum|growth/i
/** Whether an id 4 to 10 words on can be the figure's own, not that of a level it is compared with ("liegt mit 4,10 % über der Rendite der Staatsanleihe [2]"). */
function farIdFits(before: string, between: string, cited: (Fact | undefined)[]): boolean {
  if (NEW_STATEMENT.test(between)) return false
  const all = (re: RegExp): boolean => cited.every((f) => !!f && re.test(f.label))
  if (all(RELATION)) return true
  if (LEVEL_BEFORE.test(before)) return false
  if (SIDE_REMARK.test(between) && !all(GROWTH)) return false
  return !(IS_BEFORE.test(before) && COMPARED.test(between) && !MORE_OR_LESS.test(between))
}
const LATE_TAG = /^([^\d[\]().,;:!?|\n]{1,80}?)(\[\d+(?:\s*[,-]\s*\d+)*\])/
// One period between a figure and its late id ("fiel um 1,26 % über 5 Handelstage [7]") is skipped, so its digits do not
// block the id and its words do not count; the id must still fit the figure's value and must not cite the period itself.
// Also with the count in words ("over five trading days", "in drei Monaten"); NUMBER_WORDS gives its value for citesPeriod.
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twenty: 20,
  ein: 1, eine: 1, einem: 1, einen: 1, einer: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12, zwanzig: 20
}
const LATE_PERIOD = new RegExp(String.raw`(?<![\d.,])(\d{1,3}|(?<!\p{L})(?:${Object.keys(NUMBER_WORDS).join('|')}))[\s-]*(?:${PERIOD_WORDS})\b`, 'iu')
const periodValue = (count: string): number => NUMBER_WORDS[count.toLowerCase()] ?? Number(count)
const wordCount = (s: string): number => s.trim().split(/\s+/).length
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
// A further average of a list that shares the name: "SMA 20, 50 und 200", "SMA 20 [3], 50 [5] und 200 [7]".
const LIST_SEP = String.raw`(?:\s*[,/]\s*(?:(?:und|and|oder|or)\s+)?|\s+(?:und|and|oder|or)\s+)`
const AVERAGE_LIST = new RegExp(String.raw`\b(?:SMA|EMA|MA|GD)[ -]?\d{1,3}(?:\s?${IDS})*(?:${LIST_SEP}\d{1,3}(?:\s?${IDS})*)*${LIST_SEP}$`, 'i')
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
// A whole figure: no decimals, time, unit or name follows ("7,5", "14:30", "5 %", "10-K").
const WHOLE = String.raw`(?![.,:]?\d|-?\p{L}|\s?(?:%|€|\$|£|¥|×|(?:Prozent|percent)(?!\p{L})))`
const GAP = String.raw`[^\S\n]`
const BOLD = '[*_]{0,2}'
const rankIds = (name: string): string => String.raw`${GAP}*${BOLD}\)?${BOLD}${GAP}?\(?(?<${name}>(?:${IDS}${GAP}?)+)`
// Where a place lies, in the sheet's words (peers.ts), also bent ("im oberen Viertel").
const QUARTER = String.raw`${BOLD}[,:-]?${GAP}*(?:-${GAP}*)?\(?(?:(?:im|in der|in the)${GAP}+)?(?:(?:[Oo]bere|[Uu]ntere)[sn]${GAP}Viertel|[Mm]ittleren?${GAP}Hälfte|(?:[Tt]op|[Bb]ottom)${GAP}quarter|[Mm]iddle${GAP}half)`
// A word before the id, also bold or in brackets; as one of the first two, some make it another count ("7 von 9 Jahren", "9 möglichen Punkten").
// One class for all marks: several optional ones in a row would backtrack exponentially over bold words.
const WORD_START = String.raw`[*_)]{0,3}${GAP}+[*_(]{0,3}`
const WORD = String.raw`${WORD_START}[^\s\d.,;:!?()[\]|*_]+`
const OTHER_COUNT = String.raw`${WORD_START}(?:${PERIOD_WORDS}|Punkten?|points?|Quartalen?|quarters?|Schritten?|steps?)\b`
// Right after the total only: "1st of 5 this year" is a rank.
const COUNTS_OTHER = new RegExp(`^${OTHER_COUNT}`, 'u')
// A place among the compared firms: "Platz 7 von 9 [12]", "7 [12] von 9", "auf dem 7. Platz von 9 Firmen [12]", "7th of 9, top quarter [12]".
// Up to two words stand before the id; a later one is LATER_ID's.
const RANK = new RegExp(
  [
    // The rank word before the place (not "took place 5 times"), else no range ("3 bis 5 von 9") and no part of a figure or name.
    String.raw`(?:(?<![\p{L}\d]|\b[Tt](?:ak(?:e|es|en|ing)|ook)\s)(?<word>[Pp]latz|[Rr]ang|[Rr]ank(?:s|ed|ing)?|[Pp]lace)(?:${GAP}*\((?:höchster Wert zuerst|highest value first)\))?(?:${GAP}|[:|*_#])+|(?<![\p{L}\d.,:/$€£¥+[-]|\d\s?(?:-|bis|to)\s?))`,
    String.raw`(?<place>\d{1,3})(?:(?<ord>st|nd|rd|th|\.(?=${GAP}))(?:${BOLD}${GAP}+(?<after>Platz|Rang|Stelle|place|rank)(?!\p{L}|${GAP}+\d))?)?${WHOLE}(?!\.?[\s-]*(?:${PERIOD_WORDS})\b)`,
    String.raw`(?:(?:${rankIds('first')})?${BOLD}(?:(?:${GAP}+\(?|\()(?:von|(?:out${GAP}+)?of|unter|aus|among)${GAP}+(?:(?:insgesamt|den|allen|seinen|ihren|the|all|its|a total of)${GAP}+){0,2}|${GAP}*/${GAP}*)${BOLD}(?<total>\d{1,3})${WHOLE})?`,
    String.raw`(?:(?<gap>(?:(?!(?:${WORD})?${OTHER_COUNT})(?:${WORD}){1,2}?)??)(?:${QUARTER})?${rankIds('last')})?`
  ].join(''),
  'dgu'
)
// The first id after a whole place in the same sentence, no figure in between; the dot of a ticker (SAP.DE, BRK.B) ends none, unlike a missing space ("KGV.Die").
const LATER_ID = new RegExp(String.raw`(?!(?:${WORD})?${OTHER_COUNT})(?:[^\d[.…?!;|\n]|(?<=\p{L})\.(?=\p{Lu}{1,2}(?![\p{L}\d])))*(?<later>(?:${IDS}${GAP}?)+)`, 'dyu')
const MONTH_BEFORE = new RegExp(`\\b(?:${MONTHS_DE}|${MONTHS_EN})\\s$`)
// The notes that name the compared firms (peers.ts) and the firm itself (profile.ts), and a word with the figure after it ("Phillips 66").
const NAME_NOTES = /^(?:Vergleichsfirmen|Compared companies|Name laut SEC|Name according to the SEC|Name am Stichtag|Name on the cut-off date): /
const NAME_FIGURE = new RegExp(String.raw`(?<![\p{L}\d])\p{L}[\p{L}\d&.'’-]{0,60}${GAP}+(\d+)${WHOLE}`, 'gu')
// Written units after a figure that UNIT leaves out: "Phillips 66 billion" is no name.
const WRITTEN_UNIT = /^(?:Mrd|Mio|Milliarden?|Millionen?|(?:m|b|tr)illions?|bn|thousand|Tausend|Tsd|pct|(?:basis |percentage )?points?|(?:Basis|Prozent)?punkten?)(?!\p{L})/iu
// Units that only matter before a late id ("8 cents per share [14]"); not for names, whose note may go on with them.
// shortcut: a fixed list, an unlisted unit ("8 Yuan") reads as a noun; extend it when a report shows one.
const LATE_UNIT = /^(?:[kmb]|mn|mln|(?:B|Tr)illionen|Billiarden?|Hundert|hundred|Dutzend|dozen|Prozent|percent|bps?|Dollars?|Cents?|Euros?|Yen|pounds?|pence|Pfund|Franken|francs?|USD[CT]?|EUR|GBP|CHF|JPY|times|mal|fach|Zähler|Indexpunkten?)(?!\p{L})/iu
// A currency before a figure, also of a range ("$8", "USD rund 8", "USD 5 bis 8"), but not "laut SEC 8 Personen".
const CURRENCY_BEFORE = new RegExp(String.raw`(?:\p{Sc}|\b(?!SEC\b)(?:[A-Z]{3}|USD[CT]|FDUSD|GBp|US-Dollar|Dollar|Euro|Yen))(?:${GAP}|[*_:(]|(?:rund|etwa|knapp|about|around|nearly|roughly)(?!\p{L})|[\d.,]+${GAP}?(?:-|bis|to)(?!\p{L}))*$`, 'u')
// A valuation multiple named right before a figure ("KGV über 30", "a P/E above 30"): the figure is that multiple.
const MULTIPLE_BEFORE = /(?:KGV|KUV|KBV|P\/[EBS]|EV\/\p{L}+|Kurs-Gewinn-Verhältnis|price[- ]to[- ](?:earnings|sales|book)|multiples?|Multiples?|Vielfache[ns]?)[^\d.;:!?\n\[\]]{0,24}$/iu
// A currency right before a figure; only real ones: CURRENCY_BEFORE takes any three capitals, and "RSI 30" is no price.
const MONEY_BEFORE = /(?:\p{Sc}|\b(?:USD|EUR|GBP|CHF|JPY|US-Dollar|Dollar|Euro|Yen))\s?(?:(?:rund|etwa|knapp|about|around|nearly|roughly)\s)?$/u
// A unit among the words between a figure and its late id.
const hasUnit = (words: string): boolean =>
  !!UNIT.exec(words.replace(/^[\s*_]+/, ''))?.[0] || /[\p{Sc}%×‰]/u.test(words) || words.split(/[^\p{L}]+/u).some((w) => WRITTEN_UNIT.test(w) || LATE_UNIT.test(w))
// The SEC's insider form, unless "4,2", "4-5 %" or "4 - 5 %" follows; what else makes the 4 a figure is checked with its unit.
const FORM4 = new RegExp(String.raw`\bForm(?:ular)?${GAP}+4(?![.,:/-]?\d|\p{L}|${GAP}*-${GAP}*[\d.,]+${GAP}?(?:%|Prozent|percent|pct))[*_]{0,2}${GAP}*`, 'gu')
const NUMBER = /[-−]?\d[\d.,]*\d|[-−]?\d/g
// Words that say a figure is a loss ("fell 7,39 %", "7,39 % lower", "im Minus"), for a return written without a sign.
// Also inside a compound (Kursverlust, drawdown) and after the id (German verbs end the sentence: "gab 7,39 % [3] nach").
// shortcut: one word anywhere in the sentence counts, also when it belongs to another figure, and a table or list with the
// direction only in its header ("| Verlust 3M |") is marked; narrow or widen it when a report shows one.
const DOWN = new RegExp(
  String.raw`(?<!\p{L})(?:${[
    'fell', 'falls?', 'fallen', 'falling', 'drop\\p{L}*', '\\p{L}*down\\p{L}*', 'pullback\\p{L}*', 'pull(?:ed|s)?\\s+back', 'shed', 'lag(?:s|ged|ging)', 'gave\\s+(?:up|back)', 'in the red', 'correct(?:ed|ing|ion)', 'lower\\p{L}*', 'lost', 'loss\\p{L}*', 'los(?:e|es|ing)', 'declin\\p{L}*', 'decreas\\p{L}*',
    'below', 'minus', 'negativ\\p{L}*', 'slip\\p{L}*', 'slid\\p{L}*', 'shr[aiu]nk\\p{L}*', 'weak\\p{L}*', 'under', 'underperform\\p{L}*', 'retreat\\p{L}*',
    'slump\\p{L}*', 'sank', 'sunk', 'sinks?', 'sinking', 'plung\\p{L}*', 'tumbl\\p{L}*', 'dip(?:s|ped)?',
    'fiel(?:en)?', 'gefallen', 'fällt', 'sanken', 'gesunken', 'sinkt', 'verl(?:or|oren|iert|ieren)', '\\p{L}*verlust\\p{L}*', '\\p{L}*rückgang\\p{L}*', 'rutsch\\p{L}*', 'verbillig\\p{L}*', 'korrigier\\p{L}*', 'rückläufig\\p{L}*',
    'zurück\\p{L}*', 'niedriger\\p{L}*', 'unterhalb', 'darunter', 'schwäch\\p{L}*', 'abwärts', 'nachgegeben', 'nachgab(?:en)?', 'nachg(?:ibt|eben)', 'büßt\\p{L}*', 'eingebüßt', 'abschlag\\p{L}*', 'bergab', 'eingebrochen'
  ].join('|')})(?!\p{L})`,
  'iu'
)
// "gab … nach", "brach … ein": from the first verb on. One pattern for both would search on from every "gab" again.
const SPLIT_DOWN = [[/(?<!\p{L})gab(?:en)?(?!\p{L})/iu, /(?<!\p{L})(?:nach|ab)(?!\p{L})/iu], [/(?<!\p{L})brach(?:en)?(?!\p{L})/iu, /(?<!\p{L})ein(?!\p{L})/iu]]
const saysDown = (s: string): boolean => DOWN.test(s) || SPLIT_DOWN.some(([verb, end]) => { const at = s.search(verb); return at >= 0 && end.test(s.slice(at)) })
// A sentence's end for DOWN: not the dot of a date, an ordinal or an abbreviation (3. Dezember, 10.12., ca., vs., Co.); a year's dot ends one; a semicolon joins.
const SENTENCE_END = /[!?\n]|(?<!(?<!\d)\d{1,2}|\b(?:ca|rd|vs|approx|bzw|etc|Co|Inc|Corp|Ltd|Nr|inkl|exkl|vgl|z\.B|u\.a))\.(?=\s+[\p{Lu}"„“*])/u
/** A unit or currency on either side of a figure, or a multiple named before it ("$200", "5 Mrd.", "KGV über 30"). */
const unitLike = (unit: string, before: string, after: string): boolean => {
  const next = after.slice(unit.length).replace(/^[\s*_]+/, '')
  return !!unit || MONEY_BEFORE.test(before) || WRITTEN_UNIT.test(next) || LATE_UNIT.test(next) || MULTIPLE_BEFORE.test(before)
}

/** The ids of a tag: "4, 6" and a short range "9-10" (a long one, "1-29", cites only its ends). */
const idsOf = (tag: string): number[] =>
  tag.split(/\s*,\s*/).flatMap((part) => {
    const [a, b = a] = part.split(/\s*-\s*/).map(Number)
    return b >= a && b - a < 5 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a, b]
  })

/**
 * The report as the rules read it, of the same length so positions stay valid: typographic hyphens and the en dash
 * as "-" (52‑Wochen, 2026‑12‑05, –4,2 %), and a narrow or no-break space between digit groups (46 920,25) as the
 * language's thousands separator. A normal space never joins figures ("SMA 50 200"). The dot of "Mrd." or "Mio." inside a
 * sentence before a currency (with any of these spaces) is no clause end, so the id after "3.120 Mrd. USD [1]" still reaches the figure.
 */
const readable = (report: string, lang: 'de' | 'en'): string =>
  report
    .replace(/[‐-–]/g, '-')
    .replace(/\b(Mrd|Mio)\.(?=[ \u00A0\u202F](?:[A-Z]{3,5}\b|€|\$|US-Dollar|Dollar|Euro|Yen))/g, '$1 ')
    .replace(/(?<![\d.,])\d{1,3}(?:[   ]\d{3})+(?!\d)/g, (m) => m.replace(/[   ]/g, lang === 'de' ? '.' : ','))

/** Quotation for comparing: typographic apostrophes and dashes as plain ones, spaces collapsed. */
const plainQuote = (s: string): string => s.replace(/[’‘`]/g, "'").replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim()
const words = (s: string): number => s.split(' ').length
/** How far from a figure its sentence and a late id are read. */
const SENTENCE_REACH = 1000
const ID_REACH = 400
/** A piece of a quote stands in a normalized text as whole words: "increased 8" is not in "increased 8.5%" or "increased 85%". */
const standsIn = (text: string, piece: string): boolean =>
  new RegExp(`(?<![\\p{L}\\d])${piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\d]|[.,]\\d)`, 'u').test(text)

export function checkNumbers(
  report: string,
  facts: Fact[],
  lang: 'de' | 'en',
  allowed: readonly number[] = [],
  headlines: readonly string[] = [],
  texts: readonly string[] = [],
  // The rating's own thresholds ("über 5 %") must come from the sheet: an allowed figure counts only without a unit.
  bareOnly = false,
  withUnit: readonly number[] = [],
  // The sheet's own wording (labels, notes): quoting it is no misquote, but its figures are checked as usual.
  own: readonly string[] = []
): { text: string; untagged: number; mismatched: number; misquoted: number } {
  // Rules read `seen`; the marks go into the report itself.
  const seen = readable(report, lang)
  // Per character, whether it is left unchecked: a long report has more marks than each figure could look through.
  const skippedAt = new Uint8Array(seen.length)
  const skip = (a: number, b: number): void => void skippedAt.fill(1, a, b)
  // The notes of a run from a file may be longer than any the app writes.
  headlines = headlines.map((h) => h.slice(0, LIMITS.note))
  for (const re of skipFor(lang)) for (const m of seen.matchAll(re)) skip(m.index, m.index + m[0].length)
  // Quoted parts of the headline notes; a quote counts only when it is a real piece of one (3 words or 12 characters).
  const quoted = headlines.flatMap((h) => [...readable(h, lang).matchAll(QUOTE)].map((q) => plainQuote(q[1] ?? q[2] ?? q[3])))
  // Edits as [position, length to replace, new text], applied from the end.
  const edits: [number, number, string][] = []
  let misquoted = 0
  const sources = texts.length ? [...texts, ...quoted].map(normQuote) : []
  const owned = own.map(normQuote)
  for (const m of seen.matchAll(QUOTE)) {
    const inner = plainQuote(m[1] ?? m[2] ?? m[3])
    if (inner.length < 12 && words(inner) < 3) continue
    const end = m.index + m[0].length
    if (quoted.some((q) => q.includes(inner))) skip(m.index, end)
    else if (sources.length) {
      // Each part around an ellipsis of 2 words or more must be found; a lone figure between the dots never is.
      // The model's ids are no part of the source ("8 % [5] due to"); they stay in the text and are checked as usual.
      const parts = normQuote(inner.replace(/\s*\[\d+(?:\s*[,-]\s*\d+)*\]/g, '')).split('...').map((p) => p.replace(/^[\s,.;:!?()[\]]+|[\s,.;:!?()[\]]+$/g, '')).filter(Boolean)
      // Without a part of 2 words it is a term, not a quote: left as before, its figures checked as usual.
      if (!parts.some((p) => words(p) >= 2)) continue
      // All parts from one and the same source: a quote never joins two texts.
      const inOne = (list: string[]) => list.some((s) => parts.every((p) => (words(p) >= 2 ? standsIn(s, p) : !/\d/.test(p))))
      if (inOne(sources)) skip(m.index, end)
      else if (!inOne(owned)) {
        misquoted++
        edits.push([end, 0, ' [z≠]'])
      }
    }
  }
  const nameOf = (m: RegExpExecArray) => m[0].toLowerCase().replace(/\s+/g, ' ')
  const firmNames = new Set(headlines.filter((h) => NAME_NOTES.test(h)).flatMap((h) => [...readable(h, lang).matchAll(NAME_FIGURE)].map(nameOf)))
  for (const m of firmNames.size ? seen.matchAll(NAME_FIGURE) : []) {
    if (!firmNames.has(nameOf(m))) continue
    const end = m.index + m[0].length
    const rest = /^[^\S\n]*(.*)/.exec(seen.slice(end, end + ID_REACH))![1]
    // Capitals are a unit ("66 USD") unless the note's own name goes on with them ("MOTEL 6 CORP").
    const unit = UNIT.exec(rest)?.[0]
    const isFigure = WRITTEN_UNIT.test(rest) || (!!unit && !headlines.some((h) => NAME_NOTES.test(h) && h.toLowerCase().includes(`${nameOf(m)} ${unit.toLowerCase()}`)))
    if (!isFigure) skip(m.index, end)
  }
  for (const m of seen.matchAll(FORM4)) {
    const rest = seen.slice(m.index + m[0].length)
    const unit = UNIT.exec(rest)?.[0] ?? ''
    // "Form 4 $2 million": a currency, and only that, may belong to the next figure.
    const isFigure = WRITTEN_UNIT.test(rest) || (!!unit && (/%|×|x|Prozent|percent/.test(unit) || !/^\s?\d/.test(rest.slice(unit.length))))
    if (!isFigure) skip(m.index, m.index + m[0].length)
  }
  const inSkip = (a: number, b: number) => skippedAt.subarray(a, b).includes(1)
  // The total of a score that passed: its own id (if any) belongs to the score. `m` starts at `from`, the total is its first figure.
  const skipTotal = (from: number, m: RegExpExecArray) => {
    const at = from + m[0].search(/\d/)
    skip(at, at + m[1].length)
  }
  const byId = new Map(facts.map((f) => [f.id, f]))
  const totals = [9, ...facts.filter((f) => /(prüfbare Punkte|testable points)$/.test(f.label)).map((f) => f.value)]
  const periods = new Set([2, 3, 5, 9, 10, 12, 14, 20, 26, 50, 100, 200, ...facts.flatMap((f) => f.label.split(/\D+/).filter(Boolean).map(Number))])
  const taggedAt = new Uint8Array(seen.length) // the ids right after a figure, checked with it
  let untagged = 0
  let mismatched = 0
  const citedBy = (ids: string) => [...ids.matchAll(/\[([^\]]+)\]/g)].flatMap((b) => idsOf(b[1])).map((id) => byId.get(id))

  // Ranks first, as a whole: both figures and the ids are done here and get one mark at most. A sheet without a rank
  // has none to cite: a comparison gives its orders in notes ("Platz 2").
  for (const m of facts.some((f) => f.total !== undefined) ? seen.matchAll(RANK) : []) {
    const { word, place, ord, after, total, first, gap, last } = m.groups!
    const at = m.indices!.groups!
    const fits = (c: (Fact | undefined)[]) => c.every(Boolean) && c.some((f) => f?.total !== undefined && f.value === Number(place) && (!total || f.total === Number(total)))
    // A later id counts only when the whole rank fits.
    if (total) LATER_ID.lastIndex = at.total[1]
    const found = total && !first && !last ? LATER_ID.exec(seen)?.indices!.groups!.later : undefined
    // Without a rank word or an ordinal it may be a score: after a comma the id belongs to something else.
    const later = found && (word || ord || !seen.slice(at.total[1], found[0]).includes(',')) ? found : undefined
    // "Platz 1. Die Marge [16]": the dot ends the sentence, the id belongs to the next one.
    const nextSentence = !!gap && ord === '.' && !after && !total
    // After "7 [12] von 9" an id some words later cites something else.
    const lastCounts = last && !(first && gap) && !nextSentence
    const ids = [first && at.first, lastCounts && at.last, later && fits(citedBy(seen.slice(...later))) && later].filter((x) => !!x)
    const cited = ids.map(([s, e]) => citedBy(seen.slice(s, e)))
    const ranked = !!word || (!!ord && (!!after || (!!total && !COUNTS_OTHER.test(seen.slice(at.total[1])))))
    if (cited.flat().some((f) => f?.total !== undefined)) {
      // Without a rank word: "7 von 9 [12]" or "7th [12]", never a score, a date ("December 14th [12]") or a list number.
      const before = seen.slice(Math.max(0, m.index - 40), m.index)
      const bare = total ? !SCORE_NAME.test(before) : !!ord && ord !== '.' && !gap && !MONTH_BEFORE.test(before)
      if (!ranked && !bare) continue
    } else if (!ranked || inSkip(...at.place)) continue
    skip(...at.place)
    if (total) skip(...at.total)
    for (const id of ids) taggedAt.fill(1, ...id)
    const wrong = cited.findIndex((c) => !fits(c))
    if (!ids.length) {
      untagged++
      edits.push([(total ? at.total : after ? at.after : ord && ord !== '.' ? at.ord : at.place)[1], 0, ' [?]'])
    } else if (wrong >= 0) {
      mismatched++
      edits.push([seen.indexOf(']', ids[wrong][0]), 0, '≠'])
    }
  }

  for (const m of seen.matchAll(NUMBER)) {
    let start = m.index
    const end = start + m[0].length
    if (inSkip(start, end)) continue
    let token = m[0]
    // A hyphen right after a figure, an id or a unit is a dash between two figures (92,30-138,50, 3,1 %–4,2 %), not a minus.
    if (token.startsWith('-') && /(?:[\d\]%€$£¥]|\b[A-Z]{3,5})$/.test(seen.slice(Math.max(0, start - 10), start))) {
      token = token.slice(1)
      start++
    }
    const before = seen.slice(Math.max(0, start - 40), start)
    const after = seen.slice(end)
    // Digits that belong to a name: SMA50, Q3, 8-K, 10-Q.
    // With bareOnly a multiple ("30x") is a figure, not a name.
    if (/[A-Za-zÄÖÜäöüß]$/.test(before) || (/^-?[A-Za-zÄÖÜäöüß]/.test(after) && !(bareOnly && /^[x×](?![\p{L}\d])/u.test(after)))) continue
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
    // With two ids the figure must fit one of them.
    const fits = (fact: Fact | undefined, direction = true): boolean => {
      if (!fact) return false
      const tol = Math.max(0.5 * 10 ** -parsed.decimals, 0.0005 * Math.abs(fact.value)) + 1e-9
      // "fell by 4,2 %" for −4,2 is fine; a sign written out must match ("+4,2 %" for −4,2 is not).
      const signed = /^[-−]/.test(token) || before.endsWith('+')
      const wrongSign = signed && !fact.signless && fact.value !== 0 && parsed.value !== 0 && Math.sign(fact.value) !== (before.endsWith('+') ? 1 : Math.sign(parsed.value))
      // The model sees only the shown text: 29,9 rounds "29,85 %" right, though the value 29,845 would give 29,8.
      // Only a text that is the value rounded counts ("97 123,45" read as 97, or another language's figure, never does),
      // and only for a figure with fewer decimals: "62,0 %" for "62 %" (62,4) claims a precision the text does not give.
      const read = parseNumber(/^[-−]?\d(?:[\d.,]*\d)?/.exec(fact.text)?.[0] ?? '', lang)
      const shown = read && parsed.decimals < read.decimals && Math.abs(read.value - fact.value) <= 0.5 * 10 ** -read.decimals + 1e-9 ? read.value : undefined
      const near = (v: number | undefined) => v !== undefined && Math.abs(Math.abs(parsed.value) - Math.abs(v)) <= tol
      // A falling return without a sign reads as a gain unless its sentence says otherwise.
      // A minus set apart ("– 7,39 %") is a sign too.
      const undirected = () => direction && !!fact.needsDirection && fact.value < 0 && parsed.value !== 0 && !signed && !/[-−]\s$/.test(before) &&
        !saysDown(seen.slice(Math.max(0, start - SENTENCE_REACH), start).split(SENTENCE_END).at(-1)! + after.slice(0, SENTENCE_REACH).split(SENTENCE_END)[0])
      return !wrongSign && (near(fact.value) || near(shown)) && !undirected()
    }
    if (tag) {
      taggedAt.fill(1, end + unit.length, end + unit.length + tag[0].length)
      const cited = citedBy(tag[1])
      // "SMA 200 [6]": the id cites the indicator, whose label carries the period.
      const named = INDICATOR.test(before) || (!unit && AVERAGE_LIST.test(before) && cited.every(Boolean))
      if (plain && named && cited.some((f) => f?.label.split(/\D+/).includes(token))) continue
      // Every id must exist: a fitting one does not excuse an unknown one ([1, 99]).
      if (!cited.some((f) => fits(f)) || cited.some((f) => !f)) {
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
      if (cited.some((f) => fits(f)) && cited.every(Boolean)) {
        // A wrong total stays checked on its own (it gets its mark).
        if (totals.includes(Number(scoreOf[1]))) skipTotal(end, scoreOf)
      } else {
        untagged++
        edits.push([end + unit.length, 0, ' [?]'])
      }
      continue
    }
    if (plain && totals.includes(parsed.value) && TOTAL_BEFORE.test(before) && TOTAL_AFTER.test(after)) continue
    if (allowed.includes(parsed.value) && plain && !SCORE_NAME.test(before) && (!bareOnly || !unitLike(unit, before, after) || withUnit.includes(parsed.value))) continue
    // A year on its own ("2050 USD" is a price).
    if ((!unit || YEAR_BEFORE.test(before)) && plain && token.length === 4 && parsed.value >= 1990 && parsed.value <= 2100) continue
    // A late id counts only for a figure with a unit or decimals, and only when its value fits: otherwise the figure
    // stays untagged, the id may cite something else ("Rund 3 Analysten … [7]" for 3,1 %).
    // A plain whole figure takes it too when the id cites a count (no total) of exactly that value: a count is no rounded percent.
    // A written unit or a currency before it makes it no count ("8 Mio. USD [14]", "$8 per share [14]").
    const isCount = (f: Fact | undefined) => f?.unit === 'count' && f.total === undefined && f.value === parsed.value
    const bare = (between: string) => !/^[-−]/.test(token) && !before.endsWith('+') && !CURRENCY_BEFORE.test(before) && !hasUnit(between)
    const rest = after.slice(unit.length, unit.length + ID_REACH)
    const period = LATE_PERIOD.exec(rest.split('[')[0])
    const lateTag = LATE_TAG.exec(period ? rest.replace(LATE_PERIOD, '') : rest)
    const cited = lateTag ? citedBy(lateTag[2]) : []
    if (lateTag && wordCount(lateTag[1]) <= (parsed.decimals && farIdFits(before, lateTag[1], cited) ? 10 : 3)) {
      // "5 % über 5 Handelstage [2]" with the horizon 5 at [2]: the id cites the period, the figure has none.
      const citesPeriod = !!period && cited.some((f) => f?.value === periodValue(period[1]))
      if (!citesPeriod && (unit || !plain ? cited.some((f) => fits(f)) : bare(lateTag[1]) && cited.some(isCount)) && cited.every(Boolean)) continue
      // The value is right but a falling return reads as a gain: wrong like a wrong sign, not untagged.
      if (!citesPeriod && (unit || !plain) && cited.every(Boolean) && cited.some((f) => fits(f, false))) {
        mismatched++
        edits.push([seen.indexOf(lateTag[2], end + unit.length) + lateTag[2].length - 1, 0, '≠'])
        continue
      }
    }
    // An exact count may cite its id further on, also past a date: "7 are new relative to the prior-year filing [2]".
    const farTag = !unit && plain ? LATE_TAG.exec(after.slice(0, ID_REACH).replace(/\d{4}-\d{2}-\d{2}\b/, 'date')) : null
    if (farTag && wordCount(farTag[1]) <= 8 && bare(farTag[1])) {
      const cited = citedBy(farTag[2])
      if (cited.some(isCount) && cited.every(Boolean)) continue
    }
    untagged++
    edits.push([end + unit.length, 0, ' [?]'])
  }
  // An id the sheet does not have, also without a figure ("Schlagzeilen: keine [14]" on a sheet of 13 facts).
  for (const m of seen.matchAll(/\[(\d+(?:\s*[,-]\s*\d+)*)\]/g)) {
    if (taggedAt[m.index] || idsOf(m[1]).every((id) => byId.has(id))) continue
    mismatched++
    edits.push([m.index + m[0].length - 1, 0, '≠'])
  }
  // Collected from the end and joined once.
  const parts: string[] = []
  let to = report.length
  for (const [at, len, put] of edits.sort((a, b) => b[0] - a[0])) {
    parts.push(report.slice(at + len, to), put)
    to = at
  }
  const text = [report.slice(0, to), ...parts.reverse()].join('')
  return { text, untagged, mismatched, misquoted }
}
