import test from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../../../shared/i18n.ts'
import { importNotes } from './importNotes.ts'

const PC = 'Beim nächsten Abgleich wird auch der Stand auf deinem PC ersetzt. Tipp: Sichere ihn vorher am PC unter Einstellungen → „Daten sichern“.'
const PHONE = 'Beim nächsten Abgleich wird auch der Stand auf dem gekoppelten Handy ersetzt.'
const ALARMS = 'Alarme aus der Datei, deren Marke inzwischen erreicht wurde, melden sich danach.'

test('before an import the notes say what goes, what stays, and that the paired device follows', () => {
  setLang('de')
  try {
    for (const [from, on, start, stays] of [
      ['pc', 'pc', /^Ersetzt Watchlist, .* und das Übungskonto auf diesem Rechner/, /kommen dazu/],
      ['phone', 'pc', /^Ersetzt Watchlist, .* auf diesem Rechner/, /Einstellungen, Prognose-Archiv und Übungskonto bleiben; KI-Analysen und Entscheidungs-Buch kommen dazu/],
      ['phone', 'phone', /^Ersetzt Watchlist, .* und Einstellungen auf diesem Handy/, /die Kursquelle bleibt\. KI-Analysen und Entscheidungs-Buch kommen dazu/],
      ['pc', 'phone', /^Ersetzt Watchlist, .* auf diesem Handy/, /kommen dazu\. TradingAgents-Berichte, .* und API-Keys aus der Datei werden nicht übernommen/]
    ] as const) {
      const [first, ...rest] = importNotes(from, on, false)
      assert.match(first, start)
      assert.match(first, stays)
      assert.deepEqual(rest, [ALARMS])
      assert.deepEqual(importNotes(from, on, true), [first, on === 'phone' ? PC : PHONE, ALARMS])
    }
  } finally {
    setLang('en')
  }
})
