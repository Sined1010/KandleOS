import test from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../../../shared/i18n.ts'
import { amountText, importNotes, refusedNote } from './importNotes.ts'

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

test('what comes from a phone is named with the results it brought for entries of others', () => {
  setLang('de')
  try {
    assert.deepEqual(
      [amountText(0, 0, 1), amountText(2, 0, 3), amountText(2, 1, 1)],
      ['1 Ergebnis an einem anderen Eintrag', '2 Analysen und 3 Ergebnisse an anderen Einträgen', '2 Analysen, 1 Buch-Eintrag und 1 Ergebnis an einem anderen Eintrag']
    )
  } finally {
    setLang('en')
  }
})

test('after an import the note names how many analyses and book entries did not come in', () => {
  setLang('de')
  try {
    assert.deepEqual(
      [refusedNote(1, 0), refusedNote(3, 0), refusedNote(0, 1), refusedNote(0, 2), refusedNote(1, 1), refusedNote(12, 3)],
      ['1 Analyse konnte nicht übernommen werden.', '3 Analysen konnten nicht übernommen werden.', '1 Buch-Eintrag konnte nicht übernommen werden.', '2 Buch-Einträge konnten nicht übernommen werden.', '1 Analyse und 1 Buch-Eintrag konnten nicht übernommen werden.', '12 Analysen und 3 Buch-Einträge konnten nicht übernommen werden.']
    )
  } finally {
    setLang('en')
  }
  assert.deepEqual([refusedNote(1, 0), refusedNote(3, 2)], ['1 analysis could not be imported.', '3 analyses and 2 book entries could not be imported.'])
})
