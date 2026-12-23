import type { Device } from '../../../shared/backup.ts'
import { t } from '../../../shared/i18n.ts'
import { fixed } from './format.ts'

/** After an import: how many analyses did not come in (main/index.ts shows it as a notice, the window reloads). */
export const refusedNote = (n: number): string => (n === 1 ? t('1 Analyse konnte nicht übernommen werden.') : t('{n} Analysen konnten nicht übernommen werden.', { n: fixed(n, 0) }))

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
