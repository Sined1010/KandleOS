// Fixed explanations of the technical terms on the rating's sheet: the report names a term only with one of these, never
// with an explanation of its own (round 2: Piotroski, Sortino, %B and others stood there unexplained). Notes carry no digits.
import { msg, t } from '../i18n.ts'
import type { FactSheet } from './facts.ts'

/** The labels (German keys) that put a term on the sheet, and its explanation. */
export const TERMS: { labels: string[]; note: string }[] = [
  { labels: ['Piotroski F-Score'], note: msg('Piotroski F-Score: Punkte für Gewinn, Verschuldung, Liquidität und Effizienz aus dem Jahresbericht; mehr Punkte sind besser.') },
  {
    labels: ['Altman Z-Score', 'Altman Z-Score (Buchwert statt Börsenwert)', 'Altman Z-Score (ohne Börsenwert)'],
    note: msg('Altman Z-Score: Maß für die Gefahr einer Zahlungsunfähigkeit aus Bilanz und Gewinn; höher ist sicherer.')
  },
  { labels: ['Beneish M-Score'], note: msg('Beneish M-Score: statistischer Hinweis auf geschönte Zahlen; über der Prüfschwelle lohnt ein genauerer Blick, ein Beweis ist er nicht.') },
  { labels: ['Sharpe'], note: msg('Sharpe: Rendite über dem sicheren Zins im Verhältnis zu allen Schwankungen; höher ist besser.') },
  { labels: ['Sortino'], note: msg('Sortino: wie Sharpe, zählt aber nur die Schwankungen nach unten; höher ist besser.') },
  { labels: ['Calmar'], note: msg('Calmar: Rendite im Verhältnis zum größten Rückgang; höher ist besser.') },
  { labels: ['Bollinger %B (Lage im Band, 0 = unten, 1 = oben)'], note: msg('Bollinger %B: wo der Kurs im Bollinger-Band liegt, vom unteren bis zum oberen Rand.') },
  { labels: ['Value at Risk 95 %, 1 Tag (historisch)'], note: msg('Value at Risk: Tagesverlust, der in der Vergangenheit nur an wenigen schlechten Tagen überschritten wurde.') },
  { labels: ['Expected Shortfall 95 %, 1 Tag (historisch)'], note: msg('Expected Shortfall: durchschnittlicher Tagesverlust an diesen schlechtesten Tagen.') }
]

/** One explanation per term whose fact is on the sheet; calling it again adds nothing twice. */
export function addTermNotes(s: FactSheet): void {
  const labels = new Set(s.facts.map((f) => f.label))
  for (const term of TERMS) {
    const note = t(term.note)
    if (term.labels.some((l) => labels.has(t(l))) && !s.notes.includes(note)) s.notes.push(note)
  }
}
