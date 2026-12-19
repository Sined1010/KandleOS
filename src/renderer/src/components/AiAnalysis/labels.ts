// Labels shared by the panel and its tabs; a module of their own, so the panel and the tabs need not import each other.
import type { Step } from '../../../../main/analysisRun'
import { FUNDAMENTALS_KEY } from '../../../../shared/analysis/book'
import type { CoverageRow, MethodId } from '../../../../shared/analysis/coverage'
import type { Outcome } from '../../../../shared/analysis/tools'
import { msg, t } from '../../../../shared/i18n'

export const STEP: Record<Step, string> = {
  data: msg('Daten holen …'),
  settle: msg('Buch abrechnen …'),
  lessons: msg('Lehren schreiben …'),
  compute: msg('Rechnen …'),
  fetch: msg('Daten nachholen …'),
  write: msg('Modell schreibt …'),
  counter: msg('Gegenprüfung …'),
  revise: msg('Überarbeitung …'),
  check: msg('Zahlen prüfen …')
}
export const PART: Record<CoverageRow['part'], string> = { candles: msg('Kurse'), benchmark: msg('Vergleichsindex'), events: msg('Insider und Meldungen'), riskFree: msg('Zinsen'), forecast: msg('Prognosemodell'), company: msg('Firmendaten (SEC)'), peers: msg('Ähnliche Firmen'), description: msg('Firmenbeschreibung') }
export const METHOD: Record<MethodId, string> = {
  technical: msg('Technik'),
  risk: msg('Risiko'),
  compare: msg('Vergleich'),
  watchlist: msg('Watchlist'),
  scenarios: msg('Szenarien'),
  rating: msg('Bewertung'),
  thesis: msg('Thesen-Prüfung'),
  balance: msg('Bilanz-Check'),
  valuation: msg('Was der Kurs unterstellt'),
  profile: msg('Kurzporträt'),
  peers: msg('Ähnliche Firmen'),
  quarter: msg('Quartals-Rückblick'),
  filing: msg('Risiken im Jahresbericht')
}
export const OUTCOME: Record<Outcome, string> = {
  added: msg('hinzugefügt'),
  none: msg('nichts Neues'),
  refused: msg('abgelehnt'),
  failed: msg('fehlgeschlagen'),
  repeat: msg('wiederholt'),
  limit: msg('über der Grenze')
}

const METHOD_LABEL = new Map<string, string>(Object.entries(METHOD))
// 'rates' is the book's name for what coverage calls riskFree; old book entries with 'riskFree' had only the FRED T-bill rate.
const PART_LABEL = new Map<string, string>([...Object.entries(PART), ['riskFree', msg('Risikofreier Zins')], ['rates', msg('Zinsen')], ['followUp', msg('Nachholen')]])
/** The book's basis key (`methods|parts|version`) in words; a name the view does not know stays as it is. */
export const basisText = (key: string): string => {
  if (key === FUNDAMENTALS_KEY) return t('mit Firmendaten')
  const [methods = '', parts = '', version = ''] = key.split('|')
  const words = (s: string, sep: string, labels: Map<string, string>) => s.split(sep).filter(Boolean).map((x) => (labels.has(x) ? t(labels.get(x)!) : x))
  // v1 ratings were relative to the market, v2 the direction of the price itself: mixed rows must not look alike.
  return [words(methods, '+', METHOD_LABEL).join(' + '), words(parts, ',', PART_LABEL).join(', '), version === 'v1' ? t('v1 (gegen den Markt)') : version].filter(Boolean).join(' · ')
}
