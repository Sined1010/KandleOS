import type { Imported } from '../../../main/phoneImport.ts'
import { againNote, type Device } from '../../../shared/backup.ts'
import { t } from '../../../shared/i18n.ts'
import { fixed } from './format.ts'

/** „3 Analysen und 1 Buch-Eintrag“; without what there is none of. `results`: those a phone added to entries of others. */
export function amountText(runs: number, entries: number, results = 0): string {
  const parts = [
    (runs || (!entries && !results)) && (runs === 1 ? t('1 Analyse') : t('{n} Analysen', { n: fixed(runs, 0) })),
    entries && (entries === 1 ? t('1 Buch-Eintrag') : t('{n} Buch-Einträge', { n: fixed(entries, 0) })),
    results && (results === 1 ? t('1 Ergebnis an einem anderen Eintrag') : t('{n} Ergebnisse an anderen Einträgen', { n: fixed(results, 0) }))
  ].filter((x) => typeof x === 'string')
  const b = parts.pop()!
  return parts.length ? t('{a} und {b}', { a: parts.join(', '), b }) : b
}

export const refusedNote = (runs: number, entries: number): string =>
  runs + entries === 1 ? t('{what} konnte nicht übernommen werden.', { what: amountText(runs, entries) }) : t('{what} konnten nicht übernommen werden.', { what: amountText(runs, entries) })

/** After an import on the PC: all that did not come in, and whether taking the file again helps (main/index.ts shows it, the window reloads). */
export const doneNotes = (d: Imported & { failed: string[] }): string[] => [
  ...(d.runs || d.entries ? [refusedNote(d.runs, d.entries)] : []),
  ...(d.retry || d.failed.length ? [againNote(d.failed)] : []),
  ...(d.unpurged ? [t('Das Löschen der Daten eines entfernten Handys wurde abgebrochen. Reste davon können noch da sein.')] : [])
]

/** What an import does, shown before it starts. `from`: which device wrote the file, `on`: this one (shared/backup.ts importedStore). */
export function importNotes(from: Device, on: Device, paired: boolean): string[] {
  const what =
    on === 'pc'
      ? from === 'pc'
        ? t('Ersetzt Watchlist, Zeichnungen, Chart-Stände, Alarme, Einstellungen, das Prognose-Archiv und das Übungskonto auf diesem Rechner; gespeicherte Analysen kommen dazu. KandleOS lädt danach neu.')
        : t('Ersetzt Watchlist, Chart-Tabs, Zeichnungen, Chart-Stände, Indikatoren und Alarme auf diesem Rechner. Einstellungen, Prognose-Archiv und Übungskonto bleiben; KI-Analysen und Entscheidungs-Buch kommen dazu. KandleOS lädt danach neu.')
      : from === 'phone'
        ? t('Ersetzt Watchlist, Chart-Tabs, Zeichnungen, Chart-Stände, Indikatoren, Alarme und Einstellungen auf diesem Handy; die Kursquelle bleibt. KI-Analysen und Entscheidungs-Buch kommen dazu. KandleOS lädt danach neu.')
        : t('Ersetzt Watchlist, Chart-Tabs, Zeichnungen, Chart-Stände, Indikatoren und Alarme auf diesem Handy. Einstellungen bleiben; KI-Analysen und Entscheidungs-Buch kommen dazu. TradingAgents-Berichte, Prognose-Archiv, Übungskonto und API-Keys aus der Datei werden nicht übernommen. KandleOS lädt danach neu.')
  const other =
    on === 'phone'
      ? t('Beim nächsten Abgleich wird auch der Stand auf deinem PC ersetzt. Tipp: Sichere ihn vorher am PC unter Einstellungen → „Daten sichern“.')
      : t('Beim nächsten Abgleich wird auch der Stand auf dem gekoppelten Handy ersetzt.')
  return [what, ...(paired ? [other] : []), t('Alarme aus der Datei, deren Marke inzwischen erreicht wurde, melden sich danach.')]
}
